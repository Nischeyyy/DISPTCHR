"""Durable MongoDB-backed job outbox used by API workers and the background worker."""
import hashlib
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from pymongo import UpdateOne
from pymongo.errors import DuplicateKeyError

from guard_schedule import parse_datetime_utc
from production_settings import environment_name

REMINDER_LEAD = timedelta(hours=1)
# These workers also create inbox records. Direct sends have no trial work.
PREFERENCE_BY_KIND = {"shift_reminder": "shift_reminders", "community_reply": "community_notifications"}


def reminder_job(shift, now):
    if shift.get("status") != "scheduled":
        return None
    start = parse_datetime_utc(shift["start"])
    if start <= now:
        return None
    # Repeated startup scans and edits to unrelated shift fields must not
    # recreate an already delivered reminder. A transfer or new time is distinct.
    identity = f"{shift['id']}:{shift['user_id']}:{start.isoformat()}"
    key = "shift-reminder:" + hashlib.sha256(identity.encode()).hexdigest()
    return {"idempotency_key": key}, {"$setOnInsert": {
        "id": str(uuid.uuid4()), "kind": "shift_reminder", "status": "queued",
        "delivery_environment": environment_name(os.environ),
        "attempts": 0, "created_at": now.isoformat(), "updated_at": now.isoformat(),
        "available_at": max(now, start - REMINDER_LEAD).isoformat(),
        "payload": {"recipients": [shift["user_id"]], "shift_id": shift["id"], "start": start.isoformat()},
    }}


async def schedule_reminder(db, shift, session):
    operation = reminder_job(shift, datetime.now(timezone.utc))
    if operation:
        key, insert = operation
        result = await db.notification_jobs.update_one(key, insert, upsert=True, session=session)
        if result.matched_count:
            # A shift transferred back after its original reminder was suppressed.
            # Never reset a delivered item, a pending retry or a worker lease.
            await db.notification_jobs.update_one(
                {**key, "status": "suppressed"},
                {"$set": insert["$setOnInsert"], "$unset": {"purge_at": ""}}, session=session,
            )


async def backfill_reminders(db):
    """Cover existing assignments during rollout, including legacy ISO offsets."""
    now = datetime.now(timezone.utc)
    query = {"status": "scheduled", "start": {"$gte": (now - timedelta(days=1)).date().isoformat()}}
    batch = []
    async for shift in db.shifts.find(query, {"id": 1, "user_id": 1, "start": 1, "status": 1}):
        try:
            operation = reminder_job(shift, now)
        except (KeyError, AttributeError, TypeError, ValueError, OverflowError):
            logging.getLogger(__name__).warning("Skipped malformed legacy assignment during reminder backfill")
            continue
        if operation:
            batch.append(UpdateOne(*operation, upsert=True))
        if len(batch) == 500:
            await db.notification_jobs.bulk_write(batch, ordered=False)
            batch = []
    if batch:
        await db.notification_jobs.bulk_write(batch, ordered=False)


def utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def job_document(kind: str, payload: dict, idempotency_key: Optional[str] = None) -> dict:
    document = {
        "id": str(uuid.uuid4()),
        "kind": kind,
        "delivery_environment": environment_name(os.environ),
        "payload": payload,
        "status": "queued",
        "attempts": 0,
        "available_at": utc_iso(),
        "created_at": utc_iso(),
        "updated_at": utc_iso(),
    }
    if idempotency_key:
        document["idempotency_key"] = idempotency_key
    return document


async def enqueue(db, kind: str, payload: dict, idempotency_key: Optional[str] = None, *, session=None) -> Optional[str]:
    if environment_name(os.environ) == "staging" and kind not in PREFERENCE_BY_KIND:
        return None
    document = job_document(kind, payload, idempotency_key)
    job_id = document["id"]
    try:
        await db.notification_jobs.insert_one(document, **({"session": session} if session is not None else {}))
    except DuplicateKeyError:
        if session is not None or not idempotency_key:
            raise
        existing = await db.notification_jobs.find_one({"idempotency_key": idempotency_key}, {"id": 1})
        return existing["id"] if existing else job_id
    return job_id
