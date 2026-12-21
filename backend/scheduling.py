"""Atomic workforce scheduling. Keep outbound notifications outside retried transactions."""
import asyncio
import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from guard_schedule import parse_datetime_utc, valid_shift_rate
from jobs import schedule_reminder
from payroll_records import serialize_clock
from notifications import shift_notice, swap_notice


def validate_shift_interval(start: str, end: str) -> tuple[str, str]:
    try:
        start_at, end_at = parse_datetime_utc(start), parse_datetime_utc(end)
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(422, "Shift start and end must be valid ISO 8601 dates")
    if end_at <= start_at:
        raise HTTPException(422, "Shift end must be after shift start")
    return start_at.isoformat(), end_at.isoformat()


def claim_time():
    return datetime.now(timezone.utc)


class ScheduleStore:
    def __init__(self, db):
        self.db = db
        self._standalone = None

    async def configure(self, production):
        hello = await self.db.command("hello")
        if not (hello.get("setName") or hello.get("msg") == "isdbgrid"):
            if production:
                raise RuntimeError("Production scheduling requires MongoDB transactions on a replica set or sharded cluster")
            # The combined local launcher uses one process and a standalone mongod.
            self._standalone = asyncio.Lock()
        await self.db.shifts.create_index([("user_id", 1), ("end", 1)])

    async def run(self, change):
        if self._standalone is not None:
            async with self._standalone:
                return await change(None)
        async with await self.db.client.start_session() as session:
            try:
                async with asyncio.timeout(15):
                    return await session.with_transaction(
                        change, read_concern=ReadConcern("snapshot"), write_concern=WriteConcern("majority"),
                        max_commit_time_ms=5000,
                    )
            except TimeoutError as exc:
                raise HTTPException(503, "Update timed out. Refresh before retrying.") from exc

    async def lock_active_guard(self, user_id, session):
        # Serialize assignments and clock-ins with access changes on the same
        # user. A concurrent revocation forces a retry with a fresh snapshot.
        active = await self.db.users.update_one(
            {"id": user_id, "role": "employee", "access_status": {"$in": ["active", None]}},
            {"$inc": {"schedule_revision": 1}}, session=session,
        )
        return bool(active.matched_count)

    async def available(self, user_id, start, end, session, exclude=None):
        if not await self.lock_active_guard(user_id, session):
            return False
        start_at, end_at = parse_datetime_utc(start), parse_datetime_utc(end)
        query = {"user_id": user_id, "status": {"$ne": "cancelled"}}
        if exclude:
            query["id"] = {"$ne": exclude}
        # Include legacy offsets and fractional timestamps without rewriting records.
        # End dates earlier than the previous calendar day cannot overlap.
        if start_at.toordinal() > 1:
            query["end"] = {"$gte": datetime.fromordinal(start_at.toordinal() - 1).date().isoformat()}
        async for shift in self.db.shifts.find(query, {"start": 1, "end": 1}, session=session):
            if parse_datetime_utc(shift["start"]) < end_at and parse_datetime_utc(shift["end"]) > start_at:
                return False
        return True

    async def require_available(self, shift, session):
        if not await self.available(shift["user_id"], shift["start"], shift["end"], session, shift["id"]):
            raise HTTPException(409, "Scheduling conflict. The guard is unavailable or already scheduled for this time.")

    async def check_clock(self, shift_id, session):
        if await self.db.timeclock.find_one({"shift_id": shift_id}, {"_id": 1}, session=session):
            raise HTTPException(409, "This shift has a time record. Review corrections in Timeclock.")

    async def start_clock(self, shift, entry, session):
        if not await self.lock_active_guard(shift["user_id"], session):
            raise HTTPException(409, "Guard sign-in is disabled. Contact your manager.")
        expected = {k: shift.get(k) for k in ("id", "user_id", "site_id", "project_id", "start", "end")}
        expected["status"] = "scheduled"
        if not await self.db.shifts.find_one(expected, {"_id": 1}, session=session):
            raise HTTPException(409, "The shift changed. Refresh your schedule.")
        await self.db.timeclock.insert_one(dict(entry), session=session)
        result = await self.db.shifts.update_one(expected, {"$set": {"status": "active"}}, session=session)
        if not result.matched_count:
            raise HTTPException(409, "The shift changed. Refresh your schedule.")
        await self.cancel_swaps(shift["id"], session)

    async def update_clock(self, entry, update, session):
        if "hours_worked" in update:
            await serialize_clock(self.db, entry["user_id"], session)
        result = await self.db.timeclock.update_one(
            {"id": entry["id"], "revision": entry.get("revision"), "clock_out": entry.get("clock_out")},
            {"$set": update, "$inc": {"revision": 1}}, session=session,
        )
        if not result.matched_count:
            raise HTTPException(409, "Time entry changed. Refresh your timeclock.")
        if entry.get("shift_id") and "hours_worked" in update:
            change = {"hours_worked": update["hours_worked"]}
            if not entry.get("clock_out") and update.get("clock_out"):
                change["status"] = "completed"
            await self.db.shifts.update_one(
                {"id": entry["shift_id"], "user_id": entry["user_id"],
                 "status": {"$in": ["active", "scheduled", "completed"]}},
                {"$set": change}, session=session,
            )

    async def cancel_swaps(self, shift_id, session):
        # Only one active request is permitted per shift. Notify both parties
        # when an edit, clock-in or claim cancellation closes their request.
        swap = await self.db.shift_swaps.find_one_and_update(
            {"shift_id": shift_id, "status": {"$in": ["open", "accepted", "processing"]}},
            {"$set": {"status": "cancelled", "resolved_at": datetime.now(timezone.utc).isoformat(),
                      "manager_note": "The original assignment changed."},
             "$unset": {"active_shift_id": "", "decision_started_at": "", "decision_started_by": ""}},
            session=session,
        )
        if swap:
            await swap_notice(self.db, swap, "changed", session)

    async def transfer_claim(self, shift, new_guard, session):
        source = shift.get("claimed_from_open")
        if not source:
            return
        previous = shift["user_id"]
        result = await self.db.open_shifts.update_one(
            {"id": source, "claimed_by": {"$eq": previous, "$ne": new_guard}},
            {"$set": {"claimed_by.$[original]": new_guard}, "$pull": {"waitlist": new_guard}},
            array_filters=[{"original": previous}], session=session,
        )
        if not result.modified_count:
            raise HTTPException(409, "The open shift assignment changed. Refresh the schedule.")

    async def assign_claim(self, source, guard, session, *, promoted=False):
        start, end = validate_shift_interval(source["start"], source["end"])
        shift = {
            "id": str(uuid.uuid4()), "user_id": guard, "site_id": source.get("site_id"),
            "project_id": source.get("project_id"), "start": start, "end": end,
            "role": source["role"], "pay_rate": source["pay_rate"], "status": "scheduled",
            "claimed_from_open": source["id"], "instructions_acknowledged": False, "instructions_revision": 0,
        }
        await self.db.shifts.insert_one(shift, session=session)
        await schedule_reminder(self.db, shift, session)
        await shift_notice(self.db, shift, "promoted" if promoted else "claimed", session)
        await self.db.open_shifts.update_one(
            {"id": source["id"]}, {"$addToSet": {"claimed_by": guard}, "$pull": {"waitlist": guard}},
            session=session,
        )
        return shift["id"]

    async def claimable(self, source, session):
        if not valid_shift_rate(source.get("pay_rate")) or parse_datetime_utc(source["end"]) <= claim_time():
            return False
        if source.get("project_id"):
            if not await self.db.projects.find_one({
                "id": source["project_id"], "active": {"$ne": False},
                "status": {"$nin": ["completed", "cancelled"]},
            }, {"_id": 1}, session=session):
                return False
        if source.get("site_id"):
            if not await self.db.sites.find_one({
                "id": source["site_id"], "active": {"$ne": False},
            }, {"_id": 1}, session=session):
                return False
        return bool(source.get("site_id") or source.get("project_id"))

    async def claim(self, source_id, guard, session, *, waitlist=False):
        source = await self.db.open_shifts.find_one({"id": source_id}, session=session)
        if not source:
            raise HTTPException(404, "Shift not found")
        claimed = source.get("claimed_by") or []
        if guard in claimed:
            raise HTTPException(400, "Already claimed")
        if not await self.claimable(source, session):
            raise HTTPException(409, "This assignment is no longer available")
        if not await self.available(guard, source["start"], source["end"], session):
            raise HTTPException(409, "This shift overlaps an existing assignment or the account is disabled")
        full = len(claimed) >= source["spots_available"]
        if waitlist != full:
            message = ("A spot opened. Review the shift before claiming it." if waitlist else
                       "The last spot was taken. You can join the waitlist instead.")
            raise HTTPException(409, message)
        if full:
            await self.db.open_shifts.update_one(
                {"id": source_id}, {"$addToSet": {"waitlist": guard}}, session=session)
            return None, source
        return await self.assign_claim(source, guard, session), source

    async def release(self, source_id, guard, session):
        if not source_id:
            return None
        source = await self.db.open_shifts.find_one({"id": source_id}, session=session)
        if not source:
            return None
        await self.db.open_shifts.update_one(
            {"id": source_id}, {"$pull": {"claimed_by": guard, "waitlist": guard}}, session=session)
        claimed = source.get("claimed_by") or []
        if guard not in claimed or len(claimed) - 1 >= source["spots_available"]:
            return None
        if not await self.claimable(source, session):
            return None
        for candidate in source.get("waitlist") or []:
            if candidate not in claimed and await self.available(candidate, source["start"], source["end"], session):
                await self.assign_claim(source, candidate, session, promoted=True)
                return candidate, source
            await self.db.open_shifts.update_one(
                {"id": source_id}, {"$pull": {"waitlist": candidate}}, session=session)
        return None
