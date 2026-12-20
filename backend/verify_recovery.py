"""Verify frozen snapshots, invalidate restored access and review held notifications offline."""
import argparse
import asyncio
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from bson import BSON
from pymongo import MongoClient, UpdateOne
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from object_storage import ObjectStorage
from guard_schedule import parse_datetime_utc


class VerificationFailure(Exception):
    """A failure safe to report without printing employee data or credentials."""


def file_references(collection, row):
    if collection == "stored_files":
        if row["category"] not in {"attachments", "paystubs"}:
            raise VerificationFailure("Unrecognized file category")
        yield f"{row['category']}/{row['stored_name']}", row
    elif collection == "site_project_attachments":
        yield row["storage_key"], row
    elif collection == "timeclock":
        for field in ("selfie_in_media", "selfie_out_media"):
            media = row.get(field)
            if media:
                yield media["storage_key"], media
    elif collection == "incidents":
        for media in row.get("photo_media") or []:
            yield media["storage_key"], media


async def snapshot(db, storage, key):
    mac = hmac.new(key, b"disptchr-workforce-v1", hashlib.sha256)

    def append(value):
        mac.update(len(value).to_bytes(8, "big"))
        mac.update(value)

    names = sorted(n for n in db.list_collection_names() if not n.startswith("system."))
    if not {"users", "shifts", "stored_files", "notification_jobs"}.issubset(names):
        raise VerificationFailure("Missing workforce collections")
    records = files = legacy = 0
    for name in names:
        collection = db[name]
        append(name.encode())
        # Mongorestore can change index creation order. Keep compound key order.
        for index in sorted(collection.list_indexes(), key=lambda i: i["name"]):
            append(BSON.encode({k: index[k] for k in sorted(index) if k not in {"ns", "background"}}))
        with collection.find({}).sort("_id", 1).batch_size(100) as cursor:
            for row in cursor:
                append(BSON.encode(row))
                records += 1
                for path, metadata in file_references(name, row):
                    if (not re.fullmatch(r"(attachments|paystubs|site-project-attachments|private-media)/[a-zA-Z0-9._/-]+", path)
                            or any(part in {"", ".", ".."} for part in path.split("/"))):
                        raise VerificationFailure("Invalid private object path")
                    content, _ = await storage.get(path)
                    digest = hashlib.sha256(content).hexdigest()
                    if (len(content) != metadata["byte_size"]
                            or ("sha256" in metadata and metadata["sha256"] != digest)):
                        raise VerificationFailure("Private file integrity mismatch")
                    if "sha256" not in metadata:
                        legacy += 1
                    append(path.encode())
                    append(digest.encode())
                    files += 1
    return mac.hexdigest(), {"collections": len(names), "records": records, "files": files, "legacy_files": legacy}


def invalidate_access(db):
    # Never carry a login, pending password reset, signed file session,
    # device binding or stale worker heartbeat into the recovered service.
    def clear(session):
        counts = {name: db[name].delete_many({}, session=session).deleted_count
                  for name in ("manager_sessions", "refresh_tokens", "password_resets", "push_devices", "worker_health")}
        # Even a queued job may already have reached a provider after the
        # snapshot. Invalidate old leases and require a fresh review per restore.
        held = db.notification_jobs.update_many(
            {"status": {"$in": ["queued", "processing", "recovery_hold"]}},
            [{"$set": {"status": "recovery_hold", "restore_batch": str(uuid.uuid4()),
                       "restore_state": {"$cond": [{"$eq": ["$status", "recovery_hold"]}, "$restore_state", "$status"]}}},
             {"$unset": ["lease_id", "leased_until", "purge_at", "restore_decision", "restore_reviewed_at"]}],
            session=session)
        counts["notifications_held"] = held.matched_count
        return counts

    with db.client.start_session() as session:
        return session.with_transaction(clear, read_concern=ReadConcern("snapshot"),
                                        write_concern=WriteConcern("majority"))


def held_jobs(db, session=None):
    return db.notification_jobs.find({"status": "recovery_hold"}, session=session).sort("id", 1)


def review_row(job):
    # No contact details, recipient IDs, device tokens, ticket IDs or message text.
    kind = job["kind"]
    key = job.get("idempotency_key", "")
    reset = kind == "password_reset" or key.startswith("password-reset:")
    return {"id": job["id"], "batch": job["restore_batch"], "kind": kind,
            "version": hashlib.sha256(BSON.encode(job)).hexdigest(),
            "previous_status": job["restore_state"], "created_at": job.get("created_at"),
            "available_at": job.get("available_at"), "attempts": job.get("attempts", 0),
            "phase": job.get("phase", "send"), "sos": key.startswith("sos:"),
            "can_resume": not reset and kind in {"email", "sms", "push", "shift_reminder", "community_reply"},
            "decision": None}


def unique_fields(pairs):
    row = dict(pairs)
    if len(row) != len(pairs):
        raise VerificationFailure("Duplicate field in notification review")
    return row


def apply_review(db, rows):
    if not isinstance(rows, list) or not rows or not all(isinstance(row, dict) for row in rows):
        raise VerificationFailure("Expected a nonempty notification review")
    choices = {row["id"]: row for row in rows}
    if len(choices) != len(rows):
        raise VerificationFailure("Duplicate job in notification review")
    now = datetime.now(timezone.utc)

    def decide(session):
        operations = []
        counts = {"resume": 0, "discard": 0}
        for job in held_jobs(db, session):
            row = choices.get(job["id"], {})
            action = row.get("decision")
            expected = review_row(job)
            if (action not in counts or row != {**expected, "decision": action}
                    or (action == "resume" and not expected["can_resume"])):
                raise VerificationFailure("Missing, stale or invalid notification decision")
            counts[action] += 1
            fields = {"restore_decision": action, "restore_reviewed_at": now.isoformat(), "updated_at": now.isoformat()}
            change = {"$set": fields}
            if action == "resume":
                # Preserve the due date, attempt history, accepted tickets and receipt phase.
                fields["status"] = "queued"
            else:
                # Keep the deduplication key past a scheduled shift. A later
                # startup scan must not recreate a discarded future reminder.
                until = now
                if job["kind"] == "shift_reminder" and job.get("payload", {}).get("start"):
                    until = max(until, parse_datetime_utc(job["payload"]["start"]))
                fields.update(status="discarded", purge_at=until + timedelta(days=30))
                change["$unset"] = {"payload": "", "tickets": "", "last_error": ""}
            operations.append(UpdateOne({"_id": job["_id"], "status": "recovery_hold",
                                         "restore_batch": job["restore_batch"]}, change))
        if len(operations) != len(rows):
            raise VerificationFailure("Notification review does not match this restore")
        if db.notification_jobs.bulk_write(operations, session=session).matched_count != len(rows):
            raise VerificationFailure("Held notifications changed during review")
        return counts

    with db.client.start_session() as session:
        return session.with_transaction(decide, read_concern=ReadConcern("snapshot"),
                                        write_concern=WriteConcern("majority"))


def write_private(path, content):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
        handle.write(content + "\n")


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("record", "verify", "invalidate-access", "review-notifications", "apply-review"))
    parser.add_argument("path", type=Path, help="Manifest or notification review file")
    parser.add_argument("--confirm-target", help="Offline recovery host[:port]/database")
    args = parser.parse_args()
    uri = os.environ.get("RECOVERY_MONGO_URL", "")
    name = os.environ.get("RECOVERY_DB_NAME", "")
    key = os.environ.get("RECOVERY_MANIFEST_KEY", "").encode()
    reviewing = args.action in ("review-notifications", "apply-review")
    if not uri or not name or (not reviewing and len(key) < 32):
        raise VerificationFailure("Missing recovery configuration")
    test = (os.environ.get("APP_ENV") == "test" and name.startswith("disptchr_e2e_")
            and urlsplit(uri).hostname == "127.0.0.1")
    if not test and not uri.startswith(("mongodb://", "mongodb+srv://")):
        raise VerificationFailure("A managed recovery database is required")
    if args.action == "invalidate-access" or reviewing:
        host = urlsplit(uri).netloc.rsplit("@", 1)[-1]
        if not host or args.confirm_target != f"{host}/{name}":
            raise VerificationFailure("Confirm the offline workforce recovery target")
    elif args.confirm_target is not None:
        raise VerificationFailure("Unexpected recovery target confirmation")
    options = {} if test else {"tls": True, "tlsAllowInvalidCertificates": False, "tlsAllowInvalidHostnames": False}
    if reviewing:
        with MongoClient(uri, serverSelectionTimeoutMS=10000, **options) as client:
            if args.action == "review-notifications":
                rows = [review_row(job) for job in held_jobs(client[name])]
                write_private(args.path, json.dumps(rows, indent=2))
                print(json.dumps({"held": len(rows)}))
            else:
                rows = json.loads(args.path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
                print(json.dumps(apply_review(client[name], rows)))
        return
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(os.environ["RECOVERY_TEST_UPLOADS"]) if test else Path(temporary)
        if test and (not root.is_dir() or os.environ.get("STORAGE_BACKEND") != "local"):
            raise VerificationFailure("A disposable file store is required")
        storage = ObjectStorage(root, production=not test)
        with MongoClient(uri, serverSelectionTimeoutMS=10000, **options) as client:
            database = client[name]
            digest, counts = await snapshot(database, storage, key)
            if args.action != "record":
                expected = args.path.read_text(encoding="ascii").strip()
                if not hmac.compare_digest(digest, expected):
                    raise VerificationFailure("Recovery fingerprint mismatch")
            if args.action == "invalidate-access":
                counts["invalidated"] = invalidate_access(database)
    if args.action == "record":
        write_private(args.path, digest)
    print(json.dumps({"action": args.action, **counts}))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except VerificationFailure as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit("Recovery check failed. Verify database and private object access.")
