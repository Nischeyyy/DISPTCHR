"""Verify frozen snapshots or explicitly invalidate access on an offline restore."""
import argparse
import asyncio
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from bson import BSON
from pymongo import MongoClient
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from object_storage import ObjectStorage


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
        return {name: db[name].delete_many({}, session=session).deleted_count
                for name in ("manager_sessions", "refresh_tokens", "password_resets", "push_devices", "worker_health")}

    with db.client.start_session() as session:
        return session.with_transaction(clear, read_concern=ReadConcern("snapshot"),
                                        write_concern=WriteConcern("majority"))


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("record", "verify", "invalidate-access"))
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--confirm-target", help="Offline recovery host[:port]/database")
    args = parser.parse_args()
    uri = os.environ.get("RECOVERY_MONGO_URL", "")
    name = os.environ.get("RECOVERY_DB_NAME", "")
    key = os.environ.get("RECOVERY_MANIFEST_KEY", "").encode()
    if not uri or not name or len(key) < 32:
        raise VerificationFailure("Missing recovery configuration")
    test = (os.environ.get("APP_ENV") == "test" and name.startswith("disptchr_e2e_")
            and urlsplit(uri).hostname == "127.0.0.1")
    if not test and not uri.startswith(("mongodb://", "mongodb+srv://")):
        raise VerificationFailure("A managed recovery database is required")
    if args.action == "invalidate-access":
        host = urlsplit(uri).netloc.rsplit("@", 1)[-1]
        if not host or args.confirm_target != f"{host}/{name}":
            raise VerificationFailure("Confirm the offline workforce recovery target")
    elif args.confirm_target is not None:
        raise VerificationFailure("Unexpected recovery target confirmation")
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(os.environ["RECOVERY_TEST_UPLOADS"]) if test else Path(temporary)
        if test and (not root.is_dir() or os.environ.get("STORAGE_BACKEND") != "local"):
            raise VerificationFailure("A disposable file store is required")
        storage = ObjectStorage(root, production=not test)
        options = {} if test else {"tls": True, "tlsAllowInvalidCertificates": False, "tlsAllowInvalidHostnames": False}
        with MongoClient(uri, serverSelectionTimeoutMS=10000, **options) as client:
            database = client[name]
            digest, counts = await snapshot(database, storage, key)
            if args.action != "record":
                expected = args.manifest.read_text(encoding="ascii").strip()
                if not hmac.compare_digest(digest, expected):
                    raise VerificationFailure("Recovery fingerprint mismatch")
            if args.action == "invalidate-access":
                counts["invalidated"] = invalidate_access(database)
    if args.action == "record":
        with os.fdopen(os.open(args.manifest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
            handle.write(digest + "\n")
    print(json.dumps({"action": args.action, **counts}))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except VerificationFailure as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit("Recovery check failed. Verify database and private object access.")
