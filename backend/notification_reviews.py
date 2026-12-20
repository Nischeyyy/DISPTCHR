"""Director triage of terminal delivery failures. Never requeue or infer delivery."""
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

PENDING = {"status": "dead", "review": None}
PAGE_SIZE = 15
KINDS = {"push", "email", "sms", "shift_reminder", "community_reply", "password_reset"}
# Do not retrieve recipient identifiers, idempotency keys, provider errors or payloads.
PROJECTION = {key: 1 for key in (
    "id", "kind", "updated_at", "phase", "attempts", "send_attempts_failed",
    "accepted_count", "receipt_errors", "receipt_ok", "review.outcome", "review.at", "review.by", "environment_blocked",
)}
PROJECTION["_id"] = 0


class Directory(BaseModel, extra="forbid"):
    role: Literal["director"]
    view: Literal["pending", "reviewed"] = "pending"
    page: int = Field(default=1, ge=1, le=1000000)


class Decision(BaseModel, extra="forbid"):
    role: Literal["director"]
    failed_at: str = Field(min_length=1, max_length=48)
    outcome: Literal["alternate_contact", "provider_verified", "no_action"]
    confirmed: Literal[True]


def summary(job):
    receipts = job.get("phase") == "receipts"
    return {
        "id": job["id"], "failed_at": job["updated_at"],
        "kind": job["kind"] if job.get("kind") in KINDS else "other",
        "stage": "receipts" if receipts else "send",
        "environment_blocked": job.get("environment_blocked") is True,
        "send_errors": job.get("send_attempts_failed" if receipts else "attempts", 0),
        "accepted": job.get("accepted_count", 0), "receipt_errors": job.get("receipt_errors", 0),
        "receipt_ok": job.get("receipt_ok", 0), "review": job.get("review"),
    }


async def directory(db, body, session):
    pending = await db.notification_jobs.count_documents(PENDING, session=session)
    query = PENDING if body.view == "pending" else {"status": "dead", "review": {"$ne": None}}
    count = pending if body.view == "pending" else await db.notification_jobs.count_documents(query, session=session)
    pages = max(1, (count + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(body.page, pages)
    rows = db.notification_jobs.find(query, PROJECTION, session=session).sort([
        ("updated_at" if body.view == "pending" else "review.at", -1), ("id", -1),
    ]).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE)
    return {"pending": pending, "page": page, "pages": pages, "view": body.view,
            "items": [summary(job) async for job in rows]}


async def record(db, job_id, decision, actor, session):
    review = {"outcome": decision.outcome, "by": actor["name"], "actor_id": actor["id"],
              "at": datetime.now(timezone.utc).isoformat()}
    original = await db.notification_jobs.find_one_and_update(
        {**PENDING, "id": str(job_id), "updated_at": decision.failed_at},
        {"$set": {"review": review}}, projection=PROJECTION, session=session,
    )
    if not original:
        raise HTTPException(409, "Failure is no longer pending. Refresh the queue.")
    await db.access_audit.insert_one({
        "id": str(uuid.uuid4()), "action": "notification.failure_reviewed",
        "actor": actor, "occurred_at": review["at"], "job_id": str(job_id),
        "failure": summary(original), "outcome": decision.outcome,
    }, session=session)
    return {"status": "reviewed"}
