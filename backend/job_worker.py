"""DISPTCHR durable notification worker with retries and dead-letter state."""
import asyncio
import hashlib
import secrets
import logging
import os
import signal
import uuid
from datetime import datetime, timedelta, timezone

import httpx
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ReturnDocument

import notifications as notif
from jobs import REMINDER_LEAD
from guard_schedule import parse_datetime_utc
from worker_status import record_heartbeat as heartbeat

load_dotenv()
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("disptchr.worker")
MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]
EXPO_ACCESS_TOKEN = os.environ.get("EXPO_ACCESS_TOKEN", "")
MAX_ATTEMPTS = 8
HEARTBEAT_SECONDS = 20
LEASE = timedelta(minutes=5)
RECEIPT_DELAY = timedelta(minutes=15)


class LostLease(RuntimeError):
    """Another worker now owns the job."""


class Suppressed(RuntimeError):
    """An alert is closed or its original recipient has lost access."""


class DeliveryEnvironmentMismatch(RuntimeError):
    """The worker cannot deliver this job in its current environment."""


def iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


async def claim_job(db):
    now = datetime.now(timezone.utc)
    return await db.notification_jobs.find_one_and_update(
        {"$or": [
            {"status": "queued", "available_at": {"$lte": iso(now)}},
            {"status": "processing", "leased_until": {"$lte": iso(now)}},
        ]},
        {"$set": {"status": "processing", "lease_id": str(uuid.uuid4()),
                  "leased_until": iso(now + LEASE), "updated_at": iso(now)}},
        sort=[("available_at", 1), ("created_at", 1)],
        return_document=ReturnDocument.AFTER,
    )


async def checkpoint(db, job, changes):
    now = datetime.now(timezone.utc)
    changes.setdefault("$set", {})["updated_at"] = iso(now)
    result = await db.notification_jobs.update_one(
        {"_id": job["_id"], "status": "processing", "lease_id": job["lease_id"],
         "leased_until": {"$gt": iso(now)}}, changes,
    )
    if not result.matched_count:
        raise LostLease()


PREFERENCE_BY_KIND = {"shift_reminder": "shift_reminders", "community_reply": "community_notifications"}


async def active_devices(db, recipients, preference=None):
    # Evaluate live preferences and revocation at dispatch, even for queued work.
    # Process at most 100 devices in memory before contacting Expo.
    after = ""
    while True:
        page = await db.push_devices.find({
            "user_id": {"$in": recipients}, "_id": {"$gt": after},
            "expires_at": {"$gt": datetime.now(timezone.utc)},
        }).sort("_id", 1).limit(100).to_list(100)
        if not page:
            return
        after = page[-1]["_id"]
        allowed = await db.users.distinct("id", {
            "id": {"$in": [item["user_id"] for item in page]},
            "role": "employee", "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
            "preferences.push_notifications": {"$ne": False},
            **({f"preferences.{preference}": {"$ne": False}} if preference else {}),
        })
        eligible = [item for item in page if item["user_id"] in allowed]
        if not eligible:
            continue
        sessions = await db.refresh_tokens.distinct("family_id", {
            "$or": [{"user_id": item["user_id"], "family_id": item["family_id"]} for item in eligible],
            "expires_at": {"$gt": datetime.now(timezone.utc)}, "revoked_at": None,
        })
        yield [item for item in eligible if item["family_id"] in sessions]


async def remove_expired_device(db, entry):
    await db.push_devices.delete_one({"_id": entry["device"], "registration_id": entry["registration"]})


async def send_push_batches(job, client, db):
    accepted = job.setdefault("tickets", [])
    sent = {entry["device"] for entry in accepted}
    failed = False
    preference = PREFERENCE_BY_KIND.get(job["kind"])
    async for page in active_devices(db, job["payload"]["recipients"], preference):
        devices = [item for item in page if item["_id"] not in sent]
        if not devices:
            continue
        expires = None
        if preference:
            # Recheck even on partial retries. An old owner must never receive
            # an alert about a transferred shift or deleted conversation.
            notice = await current_notice(db, job)
            if not notice:
                return
            if "shift_start" in notice:
                expires = int(parse_datetime_utc(notice["shift_start"]).timestamp())
        # The device can change owners during preference and session reads.
        # Verify the registration immediately before submitting this batch.
        current = await db.push_devices.distinct("registration_id", {
            "$or": [{key: item[key] for key in ("_id", "user_id", "family_id", "registration_id")}
                    for item in devices],
        })
        devices = [item for item in devices if item["registration_id"] in current]
        if not devices:
            continue
        messages = [{
            "to": item["device_token"], "sound": "default",
            "title": notif.COMPANY["display"], "body": "Open the app to view your update.",
            "data": {"screen": "notifications"},
            **({"expiration": expires} if expires is not None else {}),
        } for item in devices]
        response = await client.post("/--/api/v2/push/send", json=messages)
        response.raise_for_status()
        tickets = response.json().get("data")
        if not isinstance(tickets, list) or len(tickets) != len(devices):
            raise RuntimeError("Incomplete push response")
        saved, expired = [], []
        for item, ticket in zip(devices, tickets):
            entry = {"device": item["_id"], "registration": item["registration_id"]}
            if isinstance(ticket, dict) and ticket.get("status") == "ok" and isinstance(ticket.get("id"), str) and ticket["id"]:
                saved.append({**entry, "ticket": ticket["id"]})
            elif isinstance(ticket, dict) and (ticket.get("details") or {}).get("error") == "DeviceNotRegistered":
                expired.append(entry)
            else:
                failed = True
        if saved:
            # Persist successful destinations before the next network call.
            await checkpoint(db, job, {"$push": {"tickets": {"$each": saved}}})
            accepted.extend(saved)
            sent.update(entry["device"] for entry in saved)
        for entry in expired:
            await remove_expired_device(db, entry)
    if failed:
        raise RuntimeError("One or more push messages were rejected")


async def check_receipts(job, client, db):
    # Never retry the send to handle an unavailable receipt.
    pending = job["tickets"]
    for offset in range(0, len(pending), 1000):
        batch = pending[offset:offset + 1000]
        response = await client.post("/--/api/v2/push/getReceipts", json={"ids": [e["ticket"] for e in batch]})
        response.raise_for_status()
        receipts = response.json()["data"]
        resolved = []
        rejected = 0
        for entry in batch:
            receipt = receipts.get(entry["ticket"])
            if not isinstance(receipt, dict) or receipt.get("status") not in {"ok", "error"}:
                continue
            if receipt["status"] == "error":
                rejected += 1
                if (receipt.get("details") or {}).get("error") == "DeviceNotRegistered":
                    await remove_expired_device(db, entry)
            resolved.append(entry["ticket"])
        if resolved:
            await checkpoint(db, job, {
                "$pull": {"tickets": {"ticket": {"$in": resolved}}},
                "$inc": {"receipt_errors": rejected, "receipt_ok": len(resolved) - rejected},
            })
            job["receipt_errors"] = job.get("receipt_errors", 0) + rejected
        if len(resolved) < len(batch):
            raise RuntimeError("Push receipts outstanding")


async def check_sos_recipient(db, job):
    # Also covers queued messages from earlier API versions.
    key = job.get("idempotency_key", "")
    if not key.startswith("sos:"):
        return
    parts = key.split(":")
    if len(parts) != 4 or parts[2] != job["kind"] or parts[2] not in {"email", "sms"}:
        raise Suppressed()
    _, alert_id, channel, manager_id = parts
    alert = await db.sos_alerts.find_one({"id": alert_id, "status": "active"}, {"site_id": 1, "project_id": 1})
    if not alert:
        raise Suppressed()
    contact = "email" if channel == "email" else "phone"
    if not await db.users.find_one({
        "id": manager_id, "role": "admin", "access_status": "active", "manager_permissions": "sos.manage",
        contact: job["payload"]["to"],
    }, {"_id": 1}):
        raise Suppressed()
    for field, collection in (("project_id", db.projects), ("site_id", db.sites)):
        if alert.get(field):
            assignment = await collection.find_one({"id": alert[field]}, {"assignment_scope": 1, "manager_ids": 1})
            if not assignment or (assignment.get("assignment_scope", "all") != "all"
                                  and manager_id not in (assignment.get("manager_ids") or [])):
                raise Suppressed()
            break


async def deliver_reset(db, payload):
    scope = {"user_id": payload["user_id"], "request_id": payload["request_id"]}
    pending = await db.password_resets.find_one(scope)
    if not pending:
        raise Suppressed()
    user = await db.users.find_one({
        "id": scope["user_id"], "role": "employee", "email": pending["email"],
        "password_version": pending.get("password_version"),
        "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
    }, {"email": 1})
    if not user:
        raise Suppressed()
    code = secrets.token_urlsafe(32)
    updated = await db.password_resets.update_one(
        {**scope, "expires_at": {"$gt": datetime.now(timezone.utc)}},
        {"$set": {"token_digest": hashlib.sha256(code.encode()).hexdigest()}},
    )
    if not updated.matched_count:
        raise Suppressed()
    link = f"disptchr://reset-password?token={code}"
    subject = f"Reset your {notif.COMPANY['display']} guard password"
    lines = [
        "Open the link on your phone or choose Enter reset code on the Guard app sign-in screen and paste this code.",
        code, "Only the latest code works. It expires 30 minutes after your request.",
        "If you did not request a reset, ignore this message. Never share your code.",
    ]
    if not await notif.send_email(
        user["email"], subject, notif.email_template(subject, lines, "Reset password", link),
        "\n\n".join(lines + [link]), disable_tracking=True,
    ):
        raise RuntimeError("Reset email delivery failed")


async def current_notice(db, job):
    payload = job["payload"]
    uid, = payload["recipients"]
    preference = PREFERENCE_BY_KIND[job["kind"]]
    if not await db.users.find_one({
        "id": uid, "role": "employee", f"preferences.{preference}": {"$ne": False},
        "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
    }, {"_id": 1}):
        return None
    if job["kind"] == "shift_reminder":
        shift = await db.shifts.find_one({
            "id": payload["shift_id"], "user_id": uid, "status": "scheduled",
        }, {"start": 1})
        start = parse_datetime_utc(payload["start"])
        if not shift or parse_datetime_utc(shift["start"]) != start:
            return None
        if not start - REMINDER_LEAD <= datetime.now(timezone.utc) < start:
            return None
        return {"title": "Shift reminder", "body": "Open your shift to review the time and location.",
                "category": "shift", "shift_id": payload["shift_id"], "shift_start": payload["start"]}
    if not await db.community_posts.find_one({
        "id": payload["post_id"], "author_id": uid, "comments.id": payload["comment_id"],
    }, {"_id": 1}):
        return None
    return {"title": "New reply", "body": "Someone commented on your community post.",
            "category": "community", "post_id": payload["post_id"]}


async def deliver_announcement(db, job, push_client):
    parts = job["idempotency_key"].split(":")
    if len(parts) < 3 or parts[2] != job["kind"]:
        raise Suppressed()
    ann = await db.announcements.find_one({"id": parts[1], "withdrawn_at": None})
    if not ann:
        if job.get("tickets"):
            return  # Still collect receipts for pushes already accepted.
        raise Suppressed()
    recipients = set(ann.get("recipient_ids") or [])
    payload = job["payload"]
    if job["kind"] == "push" and set(payload["recipients"]) <= recipients:
        return await send_push_batches(job, push_client, db)
    if job["kind"] != "email" or len(parts) != 4 or parts[3] not in recipients:
        raise Suppressed()
    user = await db.users.find_one({"id": parts[3], "role": "employee", "email": payload["to"],
                                    "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}]},
                                   {"_id": 1})
    if not user:
        raise Suppressed()
    html = notif.email_template(ann["title"], [ann["body"]], cta_text="View in App",
                                cta_link=f"disptchr://announcements?announcementId={ann['id']}")
    subject = f"[{notif.COMPANY['display']}] {ann['title']}"
    if not await notif.send_email(payload["to"], subject, html, ann["body"]):
        raise RuntimeError("Email provider unavailable or rejected message")


async def deliver(job: dict, push_client: httpx.AsyncClient, db=None) -> None:
    # This check also applies to restored leases and pending push receipts.
    source = job.get("delivery_environment")
    if source != notif.APP_ENV and (source is not None or notif.APP_ENV == "production"):
        raise DeliveryEnvironmentMismatch()
    # Hosted trials keep the inbox, but never contact external recipients.
    if notif.STAGING and (job["kind"] not in PREFERENCE_BY_KIND or job.get("phase") == "receipts"):
        raise Suppressed()
    if job.get("phase") == "receipts":
        return await check_receipts(job, push_client, db)
    payload = job["payload"]
    if job["kind"] in PREFERENCE_BY_KIND:
        notice = await current_notice(db, job)
        if not notice:
            if job.get("tickets"):
                return  # Collect receipts for devices reached before the change.
            raise Suppressed()
        # A retry or lease recovery must not duplicate the inbox item or
        # turn a previously read item unread again.
        await db.notifications.update_one({"_id": job["id"]}, {"$setOnInsert": {
            **notice, "id": job["id"], "user_id": payload["recipients"][0],
            "created_at": iso(datetime.now(timezone.utc)), "read": False,
        }}, upsert=True)
        if notif.STAGING:
            raise Suppressed()
        return await send_push_batches(job, push_client, db)
    if job["kind"] == "password_reset":
        return await deliver_reset(db, payload)
    if job.get("idempotency_key", "").startswith("password-reset:"):
        # Legacy outbox records contain pre-rendered links without account binding.
        raise Suppressed()
    if job.get("idempotency_key", "").startswith("announcement:"):
        return await deliver_announcement(db, job, push_client)
    await check_sos_recipient(db, job)
    if job["kind"] == "email":
        if not await notif.send_email(payload["to"], payload["subject"], payload["html"], payload.get("text")):
            raise RuntimeError("Email provider unavailable or rejected message")
    elif job["kind"] == "sms":
        if not await notif.send_sms(payload["to"], payload["body"]):
            raise RuntimeError("SMS provider unavailable or rejected message")
    elif job["kind"] == "push":
        if db is None:
            raise RuntimeError("Push delivery requires the database")
        await send_push_batches(job, push_client, db)
    else:
        raise RuntimeError(f"Unsupported job kind: {job['kind']}")


async def process_job(db, job, push_client):
    delivery = asyncio.create_task(deliver(job, push_client, db))
    try:
        while not delivery.done():
            done, _ = await asyncio.wait({delivery}, timeout=HEARTBEAT_SECONDS)
            if not done:
                await checkpoint(db, job, {"$set": {"leased_until": iso(datetime.now(timezone.utc) + LEASE)}})
                await heartbeat(db)
        try:
            delivery.result()
            failure = None
        except LostLease:
            raise
        except DeliveryEnvironmentMismatch:
            # Retrying on the same deployment cannot make delivery safe.
            await checkpoint(db, job, {
                "$set": {"status": "dead", "environment_blocked": True,
                         "purge_at": datetime.now(timezone.utc) + timedelta(days=90)},
                "$unset": {"payload": "", "tickets": "", "lease_id": "", "leased_until": "", "last_error": ""},
            })
            return
        except Suppressed:
            await checkpoint(db, job, {
                "$set": {"status": "suppressed", "purge_at": datetime.now(timezone.utc) + timedelta(days=30)},
                "$unset": {"payload": "", "lease_id": "", "leased_until": "", "last_error": ""},
            })
            return
        except Exception as exc:
            # Provider exceptions can include credentials, addresses and device tokens.
            failure = type(exc).__name__
        now = datetime.now(timezone.utc)
        attempts = int(job.get("attempts", 0)) + int(bool(failure))
        unset = {"leased_until": "", "lease_id": ""}
        if failure and attempts < MAX_ATTEMPTS:
            fields = {"status": "queued", "attempts": attempts, "last_error": failure,
                      "available_at": iso(now + timedelta(seconds=min(3600, 2 ** attempts * 15)))}
        elif job.get("tickets") and job.get("phase") != "receipts":
            fields = {"status": "queued", "phase": "receipts", "available_at": iso(now + RECEIPT_DELAY),
                      "attempts": 0, "send_attempts_failed": attempts, "send_failed": bool(failure),
                      "accepted_count": len(job["tickets"])}
            unset.update(payload="", last_error="")
        else:
            dead = bool(failure or job.get("send_failed") or job.get("receipt_errors"))
            fields = {"status": "dead" if dead else "completed", "attempts": attempts,
                      "purge_at": now + timedelta(days=90 if dead else 30)}
            if dead:
                fields["last_error"] = failure or "Push delivery rejected"
            else:
                fields["completed_at"] = iso(now)
                unset["last_error"] = ""
            unset.update(payload="", tickets="")
        await checkpoint(db, job, {"$set": fields, "$unset": unset})
        if failure:
            logger.warning("Job %s failed attempt %d (%s)", job["id"], attempts, failure)
    except LostLease:
        logger.warning("Notification job %s lost lease", job["id"])
    finally:
        if not delivery.done():
            delivery.cancel()
            await asyncio.gather(delivery, return_exceptions=True)


async def run() -> None:
    client = AsyncIOMotorClient(MONGO_URL, serverSelectionTimeoutMS=5_000, retryWrites=True)
    db = client[DB_NAME]
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    headers = {"Authorization": f"Bearer {EXPO_ACCESS_TOKEN}"} if EXPO_ACCESS_TOKEN else {}
    async with httpx.AsyncClient(base_url="https://exp.host", headers=headers, timeout=15.0) as push_client:
        logger.info("Notification worker started")
        next_heartbeat = datetime.min.replace(tzinfo=timezone.utc)
        while not stop.is_set():
            now = datetime.now(timezone.utc)
            if now >= next_heartbeat:
                await heartbeat(db)
                next_heartbeat = now + timedelta(seconds=HEARTBEAT_SECONDS)
            job = await claim_job(db)
            if not job:
                try:
                    await asyncio.wait_for(stop.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    pass
                continue
            try:
                await process_job(db, job, push_client)
            except Exception as exc:
                # Leave the job leased for recovery if a database operation failed.
                logger.error("Could not persist job %s (%s)", job["id"], type(exc).__name__)
    client.close()


if __name__ == "__main__":
    asyncio.run(run())
