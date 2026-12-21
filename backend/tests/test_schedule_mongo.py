"""Integration tests using a new loopback replica set and independent database clients."""
import asyncio
import io
import os
import shutil
import socket
import subprocess
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient
from starlette.datastructures import Headers

import job_worker as worker
import jobs
import server
import scheduling
from scheduling import ScheduleStore

pytestmark = pytest.mark.skipif(os.getenv("DISPTCHR_SCHEDULE_TESTS") != "1",
                                reason="Requires a local mongod executable")
ADMIN = {"id": "manager"}
CLAIM = server.ClaimShiftIn(action="claim")
JOIN = server.ClaimShiftIn(action="join_waitlist")
LEAVE = server.LeaveWaitlistIn(action="leave_waitlist")


def cancel_request(assignment_id, revision=0):
    return server.CancelClaimIn(action="cancel_claim", assignment_id=assignment_id, expected_revision=revision)


START, END = "2026-12-10T08:00:00-05:00", "2026-12-10T16:00:00-05:00"


@pytest.fixture(scope="module")
def replica(tmp_path_factory):
    cache = Path(__file__).resolve().parents[2] / ".local/mongodb-binaries"
    binary = shutil.which("mongod") or next(
        (p for p in cache.glob("mongod-*") if p.is_file() and os.access(p, os.X_OK)), None)
    if not binary:
        pytest.fail("A mongod executable is required for the replica-set tests")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    directory = tmp_path_factory.mktemp("schedule")
    host = f"127.0.0.1:{port}"
    with subprocess.Popen([binary, "--port", str(port), "--replSet", "schedule", "--bind_ip", "127.0.0.1",
                           "--nounixsocket", "--dbpath", directory], stdout=subprocess.DEVNULL) as process:
        try:
            with MongoClient(host, directConnection=True, serverSelectionTimeoutMS=15000) as admin:
                assert admin.admin.command("serverStatus")["pid"] == process.pid
                admin.admin.command("replSetInitiate", {"_id": "schedule", "members": [{"_id": 0, "host": host}]})
            with MongoClient(host, replicaSet="schedule", serverSelectionTimeoutMS=20000) as client:
                client.admin.command("ping")
            yield host
        finally:
            process.terminate()
            try:
                process.wait(15)
            except subprocess.TimeoutExpired:
                process.kill()


def exercise(replica, monkeypatch, scenario, *, real_inbox=False):
    # These fixed December fixtures must exercise the claim path before the shift ends.
    monkeypatch.setattr(scheduling, "claim_time", lambda: datetime(2026, 12, 10, 12, tzinfo=timezone.utc))
    async def run():
        client = AsyncIOMotorClient(replica, replicaSet="schedule")
        db = client["disptchr_schedule_" + uuid.uuid4().hex]
        try:
            schedules = ScheduleStore(db)
            await schedules.configure(production=True)
            monkeypatch.setattr(server, "db", db)
            monkeypatch.setattr(server, "schedules", schedules)
            monkeypatch.setattr(server, "send_push", AsyncMock())
            if not real_inbox:
                monkeypatch.setattr(server.notif, "save_inapp", AsyncMock())
            await server.ensure_indexes()
            await db.sites.insert_one({"id": "site", "name": "Site", "assignment_scope": "all"})
            await db.users.insert_many([{"id": uid, "email": uid + "@example.com", "full_name": uid,
                                        "role": "employee", "access_status": "active"} for uid in "abc"])
            await scenario(db)
        finally:
            await client.drop_database(db.name)
            client.close()

    asyncio.run(run())


async def assign(uid, start=START, end=END, manager=ADMIN):
    return await server.admin_create_shift(
        server.AdminCreateShiftIn(user_id=uid, start=start, end=end, site_id="site", pay_rate=25), manager)


async def open_shift():
    return await server.admin_create_open_shift(
        server.AdminCreateOpenShiftIn(start=START, end=END, site_id="site", pay_rate=25), ADMIN)


def test_attachment_retry_is_scoped_and_concurrent(replica, monkeypatch):
    async def scenario(db):
        await db.projects.insert_one({"id": "event", "assignment_scope": "all"})
        objects = {}
        ready = asyncio.Event()

        async def put(key, contents, media):
            objects[key] = (contents, media)
            if len(objects) >= 2:
                ready.set()
            await asyncio.wait_for(ready.wait(), timeout=5)

        async def get(key):
            return objects[key]

        async def delete(key):
            del objects[key]

        monkeypatch.setattr(server, "scan_upload_or_reject", AsyncMock())
        monkeypatch.setattr(server.storage, "put", put)
        monkeypatch.setattr(server.storage, "get", get)
        monkeypatch.setattr(server.storage, "delete", delete)
        data = b"%PDF-1.7\nInstructions"

        def upload(owner="site", filename="notice.pdf", content=data):
            file = server.MultipartFile(io.BytesIO(content), filename=filename,
                                        headers=Headers({"content-type": "application/pdf"}))
            return server.save_assignment_attachment(owner, "site" if owner == "site" else "event", file, ADMIN)

        first, second = await asyncio.gather(upload(), upload())
        assert first == second and "storage_key" not in first and "deduplicated" not in first
        assert len(objects) == 1
        assert await upload(filename="renamed.pdf") == first
        assert (await upload("project"))["id"] != first["id"]
        assert (await upload(content=data + b" revised"))["id"] != first["id"]
        assert len(objects) == await db.site_project_attachments.count_documents({}) == 3
        # Pre-index records retain their original links, even when uploaded again.
        await db.site_project_attachments.update_one({"id": first["id"]}, {"$unset": {"deduplicated": ""}})
        assert await upload() == first
        directory = [{"id": "site"}]
        await server.add_assignment_attachments(directory, "site")
        assert len(directory[0]["attachments"]) == 2
        assert first in directory[0]["attachments"]
        key = (await db.site_project_attachments.find_one({"id": first["id"]}))["storage_key"]
        objects[key] = (b"broken", "application/pdf")
        with pytest.raises(HTTPException) as failure:
            await upload()
        assert failure.value.status_code == 503

    exercise(replica, monkeypatch, scenario)


def test_reject_inactive_or_unrelated_site_but_allow_cleanup(replica, monkeypatch):
    async def scenario(db):
        await db.projects.insert_one({"id": "event", "assignment_scope": "all", "active": True})
        with pytest.raises(HTTPException) as error:
            await server.admin_create_shift(server.AdminCreateShiftIn(
                user_id="a", start=START, end=END, site_id="site", project_id="event", pay_rate=25,
            ), ADMIN)
        assert error.value.status_code == 422
        shift = await assign("a")
        await db.sites.update_one({"id": "site"}, {"$set": {"active": False}})
        with pytest.raises(HTTPException) as error:
            await open_shift()
        assert error.value.status_code == 422
        await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=0, status="cancelled"), ADMIN)
        assert await db.shifts.count_documents({"status": "cancelled"}) == 1

    exercise(replica, monkeypatch, scenario)


def test_concurrent_managers_and_guard_claim(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        tasks = [assign("a", manager={"id": str(i)}) for i in range(8)]
        tasks.append(server.claim_shift(source["id"], CLAIM, {"id": "a"}))
        results = await asyncio.gather(*tasks, return_exceptions=True)
        assert sum(isinstance(result, dict) for result in results) == 1
        assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 8
        assert await db.notifications.count_documents({"user_id": "a", "category": "shift"}) == 1
        assert await db.notification_jobs.count_documents({"kind": "push"}) == 1
        assert await db.shifts.count_documents({}) == 1
        scheduled = await db.shifts.find_one({})
        source = await db.open_shifts.find_one({})
        assert source["claimed_by"] == (["a"] if scheduled.get("claimed_from_open") else [])
        assert scheduled["start"] == "2026-12-10T13:00:00+00:00"
        await assign("a", "2026-12-10T21:00:00Z", "2026-12-10T22:00:00Z")
        assert await db.shifts.count_documents({}) == 2
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_independent_workers_and_legacy_offsets(replica, monkeypatch):
    async def scenario(db):
        await db.shifts.insert_one({"id": "legacy", "user_id": "a", "start": "2026-12-10T03:00:00-10:00",
                                    "end": "2026-12-10T04:00:00-10:00", "status": "scheduled"})
        with pytest.raises(HTTPException) as conflict:
            await assign("a", "2026-12-10T13:59:59.999999Z", "2026-12-10T15:00:00Z")
        assert conflict.value.status_code == 409
        other_client = AsyncIOMotorClient(replica, replicaSet="schedule")
        try:
            other = ScheduleStore(other_client[db.name])
            await other.configure(production=True)
            first, second = await open_shift(), await open_shift()
            results = await asyncio.gather(
                server.schedules.run(lambda s: server.schedules.claim(first["id"], "b", s)),
                other.run(lambda s: other.claim(second["id"], "b", s)), return_exceptions=True)
            assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 1
            assert await db.shifts.count_documents({"user_id": "b"}) == 1
            assert await db.open_shifts.count_documents({"claimed_by": "b"}) == 1
        finally:
            other_client.close()
    exercise(replica, monkeypatch, scenario)


def test_swap_conflict_rollback_and_open_claim_transfer(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        claimed = await server.claim_shift(source["id"], CLAIM, {"id": "a"})
        shift_id = claimed["shift_id"]
        await server.claim_shift(source["id"], JOIN, {"id": "b"})
        swap = await server.request_swap(shift_id, server.SwapRequestIn(), {"id": "a", "full_name": "A"})
        await server.volunteer_swap(swap["id"], {"id": "b", "full_name": "B"})
        blocking = await assign("b")
        approve = server.SwapActionIn(action="approve")
        with pytest.raises(HTTPException) as conflict:
            await server.admin_swap_decision(swap["id"], approve, ADMIN)
        assert conflict.value.status_code == 409
        assert await db.shifts.find_one({"id": shift_id, "user_id": "a"})
        assert await db.shift_swaps.find_one({"id": swap["id"], "status": "accepted"})
        await server.admin_delete_shift(blocking["id"], 0, ADMIN)
        await server.acknowledge_instructions(shift_id, server.ShiftRevisionIn(expected_revision=0), {"id": "a"})
        await server.admin_swap_decision(swap["id"], approve, ADMIN)
        moved = await db.shifts.find_one({"id": shift_id, "user_id": "b"})
        assert moved["instructions_revision"] == 1 and not moved["instructions_acknowledged"]
        assert "instructions_acknowledged_at" not in moved
        assert await db.open_shifts.find_one({"claimed_by": ["b"], "waitlist": []})
        await server.cancel_claim(source["id"], cancel_request(shift_id, 1), {"id": "b"})
        assert await db.shifts.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


def test_disabled_guard_coverage_is_scoped_and_preserves_time(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        actor = {"id": "director", "name": "Operator"}
        window = server.CalendarWindow(first="2026-12-10", days=1, actor_role="director")
        upcoming = await assign("a")
        active = await assign("c", "2026-12-10T06:00:00Z", "2026-12-10T11:00:00Z")
        entry = {"id": "clock", "user_id": "c", "shift_id": active["id"], "clock_out": None}
        await server.schedules.run(lambda s: server.schedules.start_clock(active, entry, s))
        await db.projects.insert_one({"id": "private", "name": "Private", "assignment_scope": "selected",
                                      "manager_ids": ["other"]})
        await db.shifts.insert_many([
            {**upcoming, "id": "private", "project_id": "private"},
            {**upcoming, "id": "old", "start": "2026-12-10T06:00:00Z", "end": "2026-12-10T13:00:00+01:00"},
            {**upcoming, "id": "cancelled", "status": "cancelled"},
        ])
        employees = await server.control_employee_directory(server.GuardDirectoryRequest(), actor)
        assert {r["id"]: r.get("coverage_count") for r in employees["employees"]} == {"a": 2, "b": None, "c": 1}
        assert "coverage_count" not in employees["employees"][1]
        assert employees["employees"][0]["coverage_date"] == "2026-12-10"
        for uid in ("a", "c"):
            await server.control_update_employee(uid, server.ControlEmployeeUpdateIn(
                expected_revision=0, status="disabled"), actor)
        with pytest.raises(HTTPException) as denied:
            await server.schedules.run(lambda s: server.schedules.start_clock(upcoming, {"id": "late"}, s))
        assert denied.value.status_code == 409 and "disabled" in denied.value.detail
        assert await db.timeclock.find({}, {"_id": 0}).to_list(2) == [entry]
        rows = (await server.control_calendar(window, actor))["shifts"]
        assert {r["id"]: r["coverage_action"] for r in rows if "coverage_action" in r} == {
            "private": "reassign", upcoming["id"]: "reassign", active["id"]: "timeclock"}
        query = server.ShiftDirectoryRequest
        for page, action in [(1, "timeclock"), (2, "reassign")]:
            results = await server.admin_shift_directory(query(period="review", page=page, size=1), ADMIN)
            assert results["review_total"] == results["total"] == 2
            assert results["shifts"][0]["coverage_action"] == action
        results = await server.admin_shift_directory(query(), ADMIN)
        assert results["total"] == 4 and sum("coverage_action" in s for s in results["shifts"]) == 2
        with pytest.raises(HTTPException) as protected:
            await server.admin_update_shift(active["id"], server.AdminUpdateShiftIn(expected_revision=0, user_id="b"), ADMIN)
        assert protected.value.status_code == 409
        await server.admin_update_shift(upcoming["id"], server.AdminUpdateShiftIn(expected_revision=0, user_id="b"), ADMIN)
        await server.schedules.run(lambda s: server.schedules.update_clock(
            entry, {"clock_out": "2026-12-10T11:00:00Z", "hours_worked": 5}, s))
        assert (await server.admin_shift_directory(query(period="review"), ADMIN))["total"] == 0
        await server.control_update_employee("a", server.ControlEmployeeUpdateIn(expected_revision=1, status="active"), actor)
        assert all("coverage_action" not in r for r in (await server.control_calendar(window, actor))["shifts"])
        assert await db.timeclock.count_documents({"user_id": "c", "hours_worked": 5}) == 1
        await db.shifts.insert_one({**active, "id": "manual", "status": "active"})
        review = await server.admin_shift_directory(query(period="review"), ADMIN)
        assert review["shifts"][0]["coverage_action"] == "check_status"
        with pytest.raises(HTTPException) as invalid:
            await server.admin_open_shift_directory(query(period="review"), ADMIN)
        assert invalid.value.status_code == 422
    exercise(replica, monkeypatch, scenario)


def test_on_duty_shift_cannot_be_swapped_deleted_or_reassigned(replica, monkeypatch):
    async def scenario(db):
        shift = await assign("a")
        swap = await server.request_swap(shift["id"], server.SwapRequestIn(), {"id": "a", "full_name": "A"})
        entry = {"id": "entry", "user_id": "a", "shift_id": shift["id"], "clock_out": None}
        await server.schedules.run(lambda s: server.schedules.start_clock(shift, entry, s))
        assert await db.shift_swaps.find_one({"id": swap["id"], "status": "cancelled"})
        with pytest.raises(HTTPException) as conflict:
            await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=0, user_id="b"), ADMIN)
        assert conflict.value.status_code == 409
        with pytest.raises(HTTPException) as conflict:
            await server.admin_delete_shift(shift["id"], 0, ADMIN)
        assert conflict.value.status_code == 409
        update = {"clock_out": END, "hours_worked": 8}
        await server.schedules.run(lambda s: server.schedules.update_clock(entry, update, s))
        assert await db.shifts.find_one({"id": shift["id"], "status": "completed", "hours_worked": 8})
        for attempt in [server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(
                expected_revision=0, user_id="b"), ADMIN), server.admin_delete_shift(shift["id"], 0, ADMIN)]:
            with pytest.raises(HTTPException) as recorded:
                await attempt
            assert recorded.value.status_code == 409 and "time record" in recorded.value.detail
        assert await db.shifts.find_one({"id": shift["id"], "user_id": "a", "hours_worked": 8})
    exercise(replica, monkeypatch, scenario)


def test_stale_marketplace_actions_never_change_the_guards_intent(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server, "now_utc", scheduling.claim_time)
        source = await open_shift()
        sid = source["id"]
        owner, other = {"id": "a"}, {"id": "b"}

        async def conflict(task):
            with pytest.raises(HTTPException) as refused:
                await task
            assert refused.value.status_code == 409

        await conflict(server.claim_shift(sid, JOIN, other))
        first = await server.claim_shift(sid, CLAIM, owner)
        await conflict(server.claim_shift(sid, CLAIM, other))
        assert await db.open_shifts.find_one({"id": sid, "claimed_by": ["a"], "waitlist": []})
        await server.claim_shift(sid, JOIN, other)
        await server.cancel_claim(sid, LEAVE, other)
        assert await db.open_shifts.find_one({"id": sid, "claimed_by": ["a"], "waitlist": []})
        await server.claim_shift(sid, JOIN, other)
        await server.cancel_claim(sid, cancel_request(first["shift_id"]), owner)
        # A second device still shows the promoted guard a leave-waitlist button.
        await conflict(server.cancel_claim(sid, LEAVE, other))
        await conflict(server.cancel_claim(sid, None, other))
        promoted = await db.shifts.find_one({"user_id": "b"})
        remove = cancel_request(promoted["id"])
        await server.admin_update_shift(promoted["id"], server.AdminUpdateShiftIn(
            expected_revision=0, role="New post", pay_rate=29), ADMIN)
        await conflict(server.cancel_claim(sid, remove, other))
        listing = (await server.list_open_shifts(other))["shifts"][0]
        actual = listing["assignment"]
        assert actual["instructions_revision"] == 1 and actual["role"] == "New post" and actual["pay_rate"] == 29
        assert "assignment" not in (await server.list_open_shifts(owner))["shifts"][0]
        remove = cancel_request(actual["id"], 1)
        await server.cancel_claim(sid, remove, other)
        newer = await server.claim_shift(sid, CLAIM, other)
        await conflict(server.cancel_claim(sid, remove, other))
        assert await db.shifts.find_one({"id": newer["shift_id"], "user_id": "b"})
        assert await db.open_shifts.find_one({"id": sid, "claimed_by": ["b"], "waitlist": []})
        await db.projects.insert_one({"id": "future", "assignment_scope": "all", "active": True,
                                      "status": "planned", "start_date": "2026-12-11", "end_date": "2026-12-12"})
        with pytest.raises(HTTPException) as outside:
            await server.admin_create_open_shift(server.AdminCreateOpenShiftIn(
                project_id="future", start=START, end=END, pay_rate=25), ADMIN)
        assert outside.value.status_code == 422 and "within" in outside.value.detail
        monkeypatch.setattr(scheduling, "claim_time", lambda: datetime(2026, 12, 11, tzinfo=timezone.utc))
        with pytest.raises(HTTPException) as expired:
            await open_shift()
        assert expired.value.status_code == 422
    exercise(replica, monkeypatch, scenario)


def test_waitlist_skips_conflict_and_releases_cancelled_claim(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        claim = await server.claim_shift(source["id"], CLAIM, {"id": "a"})
        for uid in "bc":
            assert await server.claim_shift(source["id"], JOIN, {"id": uid}) == {"status": "waitlisted"}
        await assign("b")
        await server.admin_update_shift(claim["shift_id"], server.AdminUpdateShiftIn(expected_revision=0, status="cancelled"), ADMIN)
        assert await db.open_shifts.find_one({"claimed_by": ["c"], "waitlist": []})
        assert await db.shifts.count_documents({"claimed_from_open": source["id"]}) == 1
        promoted = await db.shifts.find_one({"user_id": "c"})
        await server.cancel_claim(source["id"], cancel_request(promoted["id"]), {"id": "c"})
        assert (await server.claim_shift(source["id"], CLAIM, {"id": "a"}))["status"] == "claimed"
    exercise(replica, monkeypatch, scenario)


def test_reassignment_and_failed_commit_do_not_leave_partial_state(replica, monkeypatch):
    async def scenario(db):
        first = await assign("a")
        await assign("b")
        with pytest.raises(HTTPException) as conflict:
            await server.admin_update_shift(first["id"], server.AdminUpdateShiftIn(expected_revision=0, user_id="b"), ADMIN)
        assert conflict.value.status_code == 409
        assert await db.shifts.find_one({"id": first["id"], "user_id": "a"})
        source = await open_shift()

        async def abort(session):
            await server.schedules.claim(source["id"], "c", session)
            raise RuntimeError("rollback")

        with pytest.raises(RuntimeError, match="rollback"):
            await server.schedules.run(abort)
        assert await db.shifts.count_documents({"user_id": "c"}) == 0
        assert await db.open_shifts.find_one({"id": source["id"], "claimed_by": []})
    exercise(replica, monkeypatch, scenario)


def test_payroll_approval_release_and_concurrent_notification(replica, monkeypatch):
    async def scenario(db):
        objects = {}
        async def put(key, data, _content_type):
            objects[key] = data
        async def delete(key):
            objects.pop(key, None)
        monkeypatch.setattr(server.storage, "put", put)
        monkeypatch.setattr(server.storage, "delete", delete)
        record = await server.admin_create_payroll(server.AdminCreatePayrollIn(
            user_id="a", period_start="2026-06-01", period_end="2026-06-15",
            hours_regular=10, pay_rate=25, tax_rate=0.1, notes="internal",
            deductions=[{"label": "Item", "amount": 5}],
        ), ADMIN)
        async def update(revision, **changes):
            return await server.admin_update_payroll(record["id"], server.AdminUpdatePayrollIn(
                expected_revision=revision, **changes,
            ), ADMIN)
        assert record["net"] == 220
        with pytest.raises(HTTPException) as error:
            await update(0, status="paid")
        assert error.value.status_code == 409
        await update(0, status="approved")
        actual_enqueue = server.enqueue_job
        monkeypatch.setattr(server, "enqueue_job", AsyncMock(side_effect=RuntimeError("outbox unavailable")))
        with pytest.raises(RuntimeError, match="unavailable"):
            await update(1, status="released")
        assert not objects and await db.payroll.count_documents({"status": "approved"}) == 1
        monkeypatch.setattr(server, "enqueue_job", actual_enqueue)
        results = await asyncio.gather(update(1, status="released"), update(1, status="released"), return_exceptions=True)
        assert sorted(200 if isinstance(r, dict) else r.status_code for r in results) == [200, 409]
        assert len(objects) == 1 and next(iter(objects.values())).startswith(b"%PDF")
        assert await db.stored_files.count_documents({}) == 1
        assert await db.notification_jobs.count_documents({}) == 2
        guard = {"id": "a", "role": "employee"}
        period = await server.payroll_stub(record["id"], guard)
        assert "notes" not in period and "history" not in period
        filename = period["pay_stub_url"].split("/")[-1]
        assert await server._can_access_file(guard, "paystubs", filename)
        assert not await server._can_access_file({"id": "b"}, "paystubs", filename)
        await update(2, status="paid")
        with pytest.raises(HTTPException):
            await update(3, pay_rate=45)
        assert len(objects) == 1 and await db.notification_jobs.count_documents({}) == 4
    exercise(replica, monkeypatch, scenario)


def test_payroll_window_uses_local_clock_in_and_excludes_next_midnight(replica, monkeypatch):
    async def scenario(db):
        for idx, start in enumerate(["2026-03-08T04:59:59", "2026-03-08T05:00:00",
                                     "2026-03-09T03:59:59", "2026-03-09T04:00:00"]):
            await db.timeclock.insert_one({"id": str(idx), "user_id": "a", "clock_in": start + "+00:00",
                "hours_worked": 2, "clock_out": "2026-03-09T07:00:00+00:00"})
        kwargs = dict(period_start="2026-03-08", period_end="2026-03-08", pay_date="2026-03-09",
                      time_zone="America/Toronto", hourly_rate=20, overtime_threshold=3, overtime_multiplier=2, tax_rate=0.1)
        row = await server.calculate_payroll(server.PayrollCalculateIn(**kwargs, user_id="a"), ADMIN)
        assert row["shifts_count"] == 2 and row["gross"] == 100 and row["net"] == 90
        assert all(item["date"] == "2026-03-08" for item in row["line_items"])
        with pytest.raises(HTTPException) as error:
            await server.calculate_payroll(server.PayrollCalculateIn(**kwargs, user_id="b"), ADMIN)
        assert error.value.status_code == 422
    exercise(replica, monkeypatch, scenario)


def test_location_scope_and_ping_lifetime(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 10, 16, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        await db.projects.insert_one({"id": "restricted", "name": "Festival", "assignment_scope": "selected",
                                      "manager_ids": ["manager"], "site_id": "site", "instructions": "private"})
        await db.timeclock.insert_many([
            {"id": "duty", "user_id": "a", "site_id": "site", "project_id": "restricted", "clock_out": None,
             "clock_in": START, "clock_in_lat": 42, "clock_in_lng": -79},
            {"id": "other", "user_id": "b", "site_id": "site", "clock_out": None, "clock_in": START},
        ])
        ping = server.LocationPingIn(timeclock_id="duty", latitude=0, longitude=0, accuracy_m=4)
        with pytest.raises(HTTPException) as error:
            await server.location_ping(ping, {"id": "b"})
        assert error.value.status_code == 409
        assert await server.location_ping(ping, {"id": "a"}) == {"ok": True}
        visible = (await server.live_locations({"id": "another-manager"}))["guards"]
        assert [g["user_id"] for g in visible] == ["b"]
        assert visible[0]["stale"] is True
        locations = {g["user_id"]: g for g in (await server.live_locations(ADMIN))["guards"]}
        assert locations["a"]["project"] == {"id": "restricted", "name": "Festival"}
        assert locations["a"]["last_lat"] == locations["a"]["last_lng"] == 0
        assert locations["a"]["accuracy_m"] == 4 and not locations["a"]["stale"]
        await db.timeclock.update_one({"id": "duty"}, {"$set": {"clock_out": END}})
        await db.timeclock.insert_one({"id": "next", "user_id": "a", "site_id": "site", "clock_out": None})
        with pytest.raises(HTTPException) as error:
            await server.location_ping(ping, {"id": "a"})
        assert error.value.status_code == 409
        assert await db.location_pings.count_documents({}) == 1
        assert "last_ping_ts" not in await db.timeclock.find_one({"id": "next"})
    exercise(replica, monkeypatch, scenario)


def test_location_opt_out_serializes_with_pings_and_preserves_attendance(replica, monkeypatch):
    async def scenario(db):
        guard = {"id": "a", "preferences": {"location_sharing": True}}
        await db.timeclock.insert_one({"id": "clock", "user_id": "a", "site_id": "site",
                                       "clock_in": START, "clock_in_lat": 43, "clock_out": None})
        ping = server.LocationPingIn(timeclock_id="clock", latitude=41, longitude=-70, accuracy_m=3)
        await server.location_ping(ping, guard)
        for entry in [(await server.admin_list_timeclock(ADMIN))["entries"][0],
                      (await server.admin_get_guard("a", {**ADMIN, "manager_permissions": ["timeclock.manage"]}))["recent_clock"][0]]:
            assert not set(server.DUTY_PING_FIELDS).intersection(entry)
        results = await asyncio.gather(
            server.update_settings(server.SettingsIn(location_sharing=False), guard),
            server.location_ping(ping, guard), return_exceptions=True,
        )
        assert results[0]["location_sharing"] is False
        assert results[1] == {"ok": True} or results[1].status_code == 403
        count = await db.location_pings.count_documents({})
        with pytest.raises(HTTPException) as error:
            await server.location_ping(ping, guard)  # stale authenticated snapshot
        assert error.value.status_code == 403
        assert await db.location_pings.count_documents({}) == count
        assert (await server.live_locations(ADMIN))["guards"] == []
        entry = (await server.timeclock_status(guard))["active"]
        assert entry["clock_in_lat"] == 43 and not set(server.DUTY_PING_FIELDS).intersection(entry)
        await server.update_settings(server.SettingsIn(location_sharing=True), guard)
        assert await server.location_ping(ping, guard) == {"ok": True}
        assert (await server.live_locations(ADMIN))["guards"][0]["last_lat"] == 41
    exercise(replica, monkeypatch, scenario)


def test_project_only_overnight_dashboard_and_announcement_scope(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 11, 4, 30, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        await db.projects.insert_one({
            "id": "event", "name": "Evening event", "contact_name": "Supervisor",
            "address": "Project gate", "contact_phone": "+14165550100", "instructions": "Gate 3",
            "active": True, "status": "active", "assignment_scope": "selected", "manager_ids": ["manager"],
        })
        shift = await server.admin_create_shift(server.AdminCreateShiftIn(
            user_id="a", project_id="event", start="2026-12-11T04:00Z", end="2026-12-11T09:00Z", pay_rate=20,
        ), ADMIN)
        await db.shifts.insert_one({
            "id": "cancelled", "user_id": "a", "site_id": "site", "status": "cancelled",
            "start": "2026-12-10T14:00:00+00:00", "end": "2026-12-10T19:00:00+00:00", "pay_rate": 500,
        })
        await db.announcements.insert_many([
            {"id": "personal", "recipient_ids": ["a", "c"], "read_by": ["c"]},
            {"id": "private", "recipient_ids": ["b"]},
            {"id": "site", "site_id": "site"},
            {"id": "legacy", "read_by": ["a"]},
        ])
        guard = {"id": "a"}
        dashboard = await server.dashboard.__wrapped__(request=None, user=guard, time_zone="America/Toronto")
        assert dashboard["today_shift"]["id"] == shift["id"]
        assert dashboard["today_shift"]["site"] is None
        assert dashboard["emergency_contacts"][-1]["phone"] == "+14165550100"
        assert dashboard["unread_announcements"] == 1
        notices = (await server.announcements(guard))["announcements"]
        assert {notice["id"] for notice in notices} == {"personal", "legacy"}
        assert all("recipient_ids" not in notice and "read_by" not in notice for notice in notices)
        with pytest.raises(HTTPException) as error:
            await server.ack_announcement("private", guard)
        assert error.value.status_code == 404
        await server.ack_announcement("personal", guard)
        detail = await server.get_shift(shift["id"], guard)
        assert detail["project"]["instructions"] == "Gate 3"
        assert "manager_ids" not in detail["project"]
        stats = await server.schedule_stats(guard, "America/Toronto", True)
        assert stats["week_hours"] == 5 and stats["week_earnings"] == 100
        await db.timeclock.insert_one({"id": "night", "shift_id": shift["id"], "user_id": "a", "clock_out": None})
        monkeypatch.setattr(server, "now_utc", lambda: now.replace(hour=10))
        after_midnight = await server.dashboard.__wrapped__(request=None, user=guard, time_zone="America/Toronto")
        assert after_midnight["today_shift"]["id"] == shift["id"]
        assert after_midnight["unread_announcements"] == 0
    exercise(replica, monkeypatch, scenario)


def test_closed_locations_and_expired_shifts_cannot_be_claimed_or_promoted(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server, "now_utc", scheduling.claim_time)
        source = await open_shift()
        original = await server.claim_shift(source["id"], CLAIM, {"id": "a"})
        await server.claim_shift(source["id"], JOIN, {"id": "b"})
        await db.sites.update_one({"id": "site"}, {"$set": {"active": False}})
        assert (await server.list_open_shifts({"id": "c"}))["shifts"] == []
        with pytest.raises(HTTPException) as rejected:
            await server.claim_shift(source["id"], CLAIM, {"id": "c"})
        assert rejected.value.status_code == 409
        await server.cancel_claim(source["id"], cancel_request(original["shift_id"]), {"id": "a"})
        assert not await db.shifts.find_one({"user_id": "b"})
        await db.sites.update_one({"id": "site"}, {"$set": {"active": True}})
        monkeypatch.setattr(scheduling, "claim_time", lambda: datetime(2026, 12, 11, tzinfo=timezone.utc))
        with pytest.raises(HTTPException) as expired:
            await server.claim_shift(source["id"], CLAIM, {"id": "c"})
        assert expired.value.status_code == 409
    exercise(replica, monkeypatch, scenario)


def test_import_payroll_review_and_race(replica, monkeypatch):
    import io
    import openpyxl

    async def scenario(db):
        await db.users.update_one({"id": "a"}, {"$set": {"licence_number": "00123456"}})
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.append(["Name", "Licence", "Date", "Project", "Position", "Start", "End", "Hours"])
        sheet.append(["A", "00123456", "2030-01-02", "Site", "Desk", "", "", 8.25])
        sheet.append(["A", "00123456", None, "Site", "Desk", "", "", 5])
        sheet.append(["Other", "00000001", "2030-01-03", "Other", "Gate", "", "", 1])
        data = io.BytesIO()
        workbook.save(data)

        async def preview(admin=ADMIN, first=None):
            upload = server.UploadFile(io.BytesIO(data.getvalue()), filename="timesheet.xlsx")
            result = await server.parse_timesheet_upload(upload, first, None, admin)
            assert len(result["issues"]) == 1 and result["total_hours"] == 9.25
            return server.PayrollImportIn(preview_id=result["preview_id"], entries=[
                {"lic_number": row["lic_number"], "pay_rate": 24.13} for row in result["guards"]
            ])

        body = await preview()
        with pytest.raises(HTTPException) as error:
            await server.bulk_create_payroll(body, ADMIN)
        assert error.value.status_code == 422
        body.acknowledge_exclusions = True
        other = {"id": "another-manager"}
        with pytest.raises(HTTPException) as error:
            await server.bulk_create_payroll(body, other)
        assert error.value.status_code == 409
        await db.users.update_one({"id": "b"}, {"$set": {"licence_number": "00123456"}})
        with pytest.raises(HTTPException) as error:
            await server.bulk_create_payroll(body, ADMIN)
        assert error.value.status_code == 409
        assert await db.payroll.count_documents({}) == 0
        await db.users.update_one({"id": "b"}, {"$unset": {"licence_number": ""}})
        competing = await preview(other)
        competing.acknowledge_exclusions = True
        results = await asyncio.gather(server.bulk_create_payroll(body, ADMIN),
                                       server.bulk_create_payroll(competing, other), return_exceptions=True)
        assert {"created": 2} in results
        assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 1
        record = await db.payroll.find_one({"user_id": "a"})
        assert record["source_rows"] == [2] and record["gross"] == 199.07
        assert record["status"] == "submitted" and len(record["import_sha256"]) == 64
        assert await db.payroll.find_one({"user_id": "ext:00000001"})
        overlap = await preview(first=datetime(2030, 1, 1).date())
        overlap.acknowledge_exclusions = True
        with pytest.raises(HTTPException) as error:
            await server.bulk_create_payroll(overlap, ADMIN)
        assert error.value.status_code == 409
        assert await db.payroll.count_documents({}) == 2
        await db.payroll_previews.update_one({"_id": body.preview_id}, {"$set": {"expires_at": datetime(2000, 1, 1)}})
        with pytest.raises(HTTPException) as error:
            await server.bulk_create_payroll(body, ADMIN)
        assert "expired" in error.value.detail
    exercise(replica, monkeypatch, scenario)


def test_dashboard_activity_access_and_calendar(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server, "now_utc", lambda: datetime(2026, 3, 9, 3, 30, tzinfo=timezone.utc))
        await db.projects.insert_one({"id": "project", "assignment_scope": "all"})
        await db.shifts.insert_many([
            {"id": str(i), "user_id": "a", "start": start, "status": status, **where}
            for i, (start, status, where) in enumerate([
                ("2026-03-08T04:59:00+00:00", "assigned", {"site_id": "site"}),
                ("2026-03-08T05:00:00+00:00", "assigned", {"site_id": "site"}),
                ("2026-03-09T03:30:00+00:00", "assigned", {"project_id": "project"}),
                ("2026-03-09T04:00:00+00:00", "assigned", {"site_id": "site"}),
                ("2026-03-08T18:00:00+00:00", "cancelled", {"site_id": "site"}),
                ("2026-03-08T18:00:00+00:00", "assigned", {"site_id": "site", "project_id": "private"}),
            ])
        ])
        await db.incidents.insert_many([{"id": "visible", "site_id": "site", "status": "open"},
                                        {"id": "hidden", "site_id": "private", "status": "open"}])
        await db.timeclock.insert_one({"id": "clock", "user_id": "a", "site_id": "site", "clock_out": None})
        await db.payroll.insert_one({"id": "pay", "user_id": "a", "status": "submitted"})
        summary = await server.admin_dashboard({**ADMIN, "manager_permissions": ["dashboard.view"]}, "America/Toronto")
        assert set(summary) == {"shift_activity", "active_clocked", "total_guards", "shifts_today"}
        assert len(summary["shift_activity"]) == 14
        assert summary["shift_activity"][-2:] == [
            {"date": "2026-03-07", "sites": 1, "projects": 0},
            {"date": "2026-03-08", "sites": 1, "projects": 1}]
        assert summary["shifts_today"] == 2
        full = await server.admin_dashboard({**ADMIN, "manager_permissions": list(server.MANAGER_PERMISSION_KEYS)})
        assert full["pending_payroll"] == full["active_clocked"] == full["open_incidents"] == 1
        assert full["active_entries"][0]["user"]["full_name"] == "a"
        assert [item["id"] for item in full["recent_incidents"]] == ["visible"]

    exercise(replica, monkeypatch, scenario)


async def drain_notices(db):
    while job := await worker.claim_job(db):
        await worker.process_job(db, job, None)
    assert not await db.notification_jobs.count_documents({"status": {"$nin": ["completed", "suppressed"]}})


def test_reminder_scheduling_rollback_offsets_and_transfers(replica, monkeypatch):
    async def scenario(db):
        start = datetime.now(timezone.utc) + timedelta(minutes=30)
        end = (start + timedelta(hours=2)).isoformat()
        with monkeypatch.context() as patch:
            patch.setattr(server, "schedule_reminder", AsyncMock(side_effect=RuntimeError("queue failed")))
            with pytest.raises(RuntimeError):
                await assign("a", start.isoformat(), end)
            assert not await db.shifts.count_documents({})

        shift = await assign("a", start.isoformat(), end)
        moved = (start + timedelta(minutes=10)).isoformat()
        await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=0, user_id="b", start=moved), ADMIN)
        await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=1, notes="Updated"), ADMIN)
        await jobs.backfill_reminders(db)
        await drain_notices(db)
        assert await db.notification_jobs.count_documents({"kind": "shift_reminder"}) == 2
        assert await db.notification_jobs.count_documents({"status": "suppressed"}) == 1
        assert (await server.get_notifications({"id": "a"}))["notifications"] == []
        owner = {"id": "b"}
        notice, = (await server.get_notifications(owner))["notifications"]
        assert notice["shift_id"] == shift["id"] and notice["shift_start"] == moved
        assert await server.get_unread_count(owner) == {"count": 1}
        await server.mark_notification_read(notice["id"], owner)
        assert await server.get_unread_count(owner) == {"count": 0}

        await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=2, user_id="c"), ADMIN)
        changed, = (await server.get_notifications(owner))["notifications"]
        assert "shift_id" not in changed and "shift_start" not in changed and changed["read"]
        await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(expected_revision=3, user_id="a", start=start.isoformat()), ADMIN)
        await drain_notices(db)
        assert await server.get_unread_count({"id": "a"}) == {"count": 1}
        assert await server.get_unread_count({"id": "c"}) == {"count": 0}

        later = start + timedelta(hours=4)
        await db.shifts.insert_one({"id": "legacy", "user_id": "c", "status": "scheduled",
                                    "start": later.astimezone(timezone(timedelta(hours=-5))).isoformat()})
        await asyncio.gather(jobs.backfill_reminders(db), jobs.backfill_reminders(db))
        assert await db.notification_jobs.count_documents({"status": "queued"}) == 1
        queued = await db.notification_jobs.find_one({"status": "queued"})
        assert queued["available_at"] == (later - timedelta(hours=1)).isoformat()
        assert await worker.claim_job(db) is None
    exercise(replica, monkeypatch, scenario)


def test_reminder_cancellation_deletion_and_live_opt_out(replica, monkeypatch):
    async def scenario(db):
        start = datetime.now(timezone.utc) + timedelta(minutes=25)
        a, b, _ = [await assign(uid, start.isoformat(), (start + timedelta(hours=1)).isoformat())
                   for uid in "abc"]
        await server.admin_update_shift(a["id"], server.AdminUpdateShiftIn(expected_revision=0, status="cancelled"), ADMIN)
        await server.admin_delete_shift(b["id"], 0, ADMIN)
        await server.update_settings(server.SettingsIn(shift_reminders=False), {"id": "c"})
        await drain_notices(db)
        assert await db.notification_jobs.count_documents({"status": "suppressed"}) == 3
        assert not await db.notifications.count_documents({})
    exercise(replica, monkeypatch, scenario)


def test_reminder_follows_waitlist_promotion_and_approved_swap(replica, monkeypatch):
    async def scenario(db):
        start = datetime.now(timezone.utc) + timedelta(minutes=30)
        monkeypatch.setattr(scheduling, "claim_time", lambda: datetime.now(timezone.utc))
        source = await server.admin_create_open_shift(server.AdminCreateOpenShiftIn(
            start=start.isoformat(), end=(start + timedelta(hours=2)).isoformat(), site_id="site", pay_rate=25), ADMIN)
        original = await server.claim_shift(source["id"], CLAIM, {"id": "a"})
        await server.claim_shift(source["id"], JOIN, {"id": "b"})
        await server.cancel_claim(source["id"], cancel_request(original["shift_id"]), {"id": "a"})
        promoted = await db.shifts.find_one({"user_id": "b"})
        swap = await server.request_swap(promoted["id"], server.SwapRequestIn(), {"id": "b", "full_name": "B"})
        await server.volunteer_swap(swap["id"], {"id": "c", "full_name": "C"})
        await server.admin_swap_decision(swap["id"], server.SwapActionIn(action="approve"), ADMIN)
        await drain_notices(db)
        assert await db.notification_jobs.count_documents({"kind": "shift_reminder", "status": "suppressed"}) == 2
        notice, = await db.notifications.find({}).to_list(10)
        assert notice["user_id"] == "c" and notice["shift_id"] == promoted["id"]
    exercise(replica, monkeypatch, scenario)


def test_community_reply_author_only_and_live_preferences(replica, monkeypatch):
    async def scenario(db):
        owner, other = {"id": "a", "full_name": "A"}, {"id": "b", "full_name": "B"}
        await db.community_posts.insert_one({"id": "post", "author_id": "a", "comments": []})
        comment = server.CommunityCommentIn(body="Private contents")
        await server.add_community_comment("post", comment, owner)
        assert not await db.notification_jobs.count_documents({})
        await server.add_community_comment("post", comment, other)
        assert "Private contents" not in str(await db.notification_jobs.find_one({}))
        await drain_notices(db)
        notice, = (await server.get_notifications(owner))["notifications"]
        assert notice["post_id"] == "post" and "Private contents" not in str(notice)
        assert (await server.list_community_posts(None, owner, "post"))["posts"][0]["comment_count"] == 2
        assert (await server.list_community_posts(None, other, "post"))["posts"] == []
        await server.add_community_comment("post", comment, other)
        await server.update_settings(server.SettingsIn(community_notifications=False), owner)
        await drain_notices(db)
        await server.update_settings(server.SettingsIn(community_notifications=True), owner)
        await server.add_community_comment("post", comment, other)
        await db.community_posts.delete_one({"id": "post"})
        await drain_notices(db)
        assert await db.notification_jobs.count_documents({"status": "suppressed"}) == 2
        assert await db.notifications.count_documents({}) == 1
    exercise(replica, monkeypatch, scenario)


def test_incomplete_shift_rate_keeps_hours_without_offering_unknown_pay(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server, "now_utc", lambda: datetime(2026, 12, 10, 12, tzinfo=timezone.utc))
        shift = await assign("a")
        source = await open_shift()
        await db.open_shifts.update_one({"id": source["id"]}, {"$unset": {"pay_rate": ""}})
        with pytest.raises(HTTPException) as conflict:
            await server.claim_shift(source["id"], CLAIM, {"id": "b"})
        assert conflict.value.status_code == 409
        assert not await db.shifts.find_one({"user_id": "b"})
        for rate in [None, "25", -1, 0, 25]:
            await db.shifts.update_one({"id": shift["id"]}, {"$set": {"pay_rate": rate}})
            stats = await server.schedule_stats({"id": "a"})
            assert stats["week_hours"] == 8
            assert stats["earnings_incomplete"] == (rate not in (0, 25))
            if rate in (0, 25):
                assert stats["week_earnings"] == 8 * rate
    exercise(replica, monkeypatch, scenario)


def test_shared_site_does_not_grant_access_to_private_project(replica, monkeypatch):
    async def scenario(db):
        permissions = ["guards.manage", "scheduling.manage", "timeclock.manage"]
        site_manager = {"id": "other", "manager_permissions": permissions}
        event_manager = {**ADMIN, "manager_permissions": permissions}
        await db.projects.insert_one({"id": "event", "name": "Event", "site_id": "site",
                                      "assignment_scope": "selected", "manager_ids": [ADMIN["id"]]})
        private = {"id": "private", "site_id": "site", "project_id": "event", "user_id": "a"}
        shared = {"id": "shared", "site_id": "site", "user_id": "a"}
        for collection in [db.shifts, db.open_shifts, db.timeclock, db.incidents, db.sos_alerts]:
            await collection.insert_many([{**row, "status": "active", "clock_out": END} for row in (private, shared)])
        for collection in [db.incidents, db.sos_alerts]:
            await collection.insert_one({"id": "unassigned", "user_id": "a", "status": "active"})
        await db.shift_swaps.insert_one({**private, "status": "accepted"})
        for rows in [(await server.admin_list_shifts(site_manager, shift_status=None))["shifts"],
                     (await server.admin_list_open_shifts(site_manager))["shifts"],
                     (await server.admin_list_timeclock(site_manager))["entries"]]:
            assert [row["id"] for row in rows] == ["shared"]
            assert rows[0]["site"] == {"id": "site", "name": "Site"}
        for rows in [(await server.admin_list_incidents(site_manager, None))["incidents"],
                     (await server.list_sos_active(site_manager))["alerts"]]:
            assert {row["id"] for row in rows} == {"shared", "unassigned"}
        limited = await server.admin_get_guard("a", site_manager)
        full = await server.admin_get_guard("a", event_manager)
        none = await server.admin_get_guard("a", ADMIN)
        for key in ["recent_shifts", "recent_clock"]:
            assert none[key] is None
            assert [row["id"] for row in limited[key]] == ["shared"]
            assert {row["id"] for row in full[key]} == {"private", "shared"}
        with pytest.raises(HTTPException) as denied:
            await server.acknowledge_sos("private", site_manager)
        assert denied.value.status_code == 403
        with pytest.raises(HTTPException) as missing:
            await server.admin_swap_decision("private", server.SwapActionIn(action="reject"), site_manager)
        assert missing.value.status_code == 404
        await server.require_manager_record_access(event_manager, "site", "event")
        await db.projects.update_one({"id": "event"}, {"$set": {"manager_ids": []}})
        assert [row["id"] for row in (await server.admin_get_guard("a", event_manager))["recent_clock"]] == ["shared"]

    exercise(replica, monkeypatch, scenario)


def test_trial_keeps_sos_and_announcements_in_portal(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server.notif, "STAGING", True)
        await db.users.insert_one({"id": "manager", "email": "manager@example.invalid",
                                   "phone": "+12025550123", "role": "admin",
                                   "access_status": "active", "manager_permissions": ["sos.manage"]})
        await db.timeclock.insert_one({"user_id": "a", "site_id": "site", "clock_out": None})
        guard = {"id": "a", "full_name": "A"}
        alert = await server.trigger_sos(server.SOSIn(request_id=uuid.uuid4()), guard)
        assert alert["dispatch"] == "portal_only"
        assert (await server.own_sos_status(alert["id"], guard))["dispatch"] == "portal_only"
        assert await db.notifications.find_one({"user_id": "manager", "category": "sos"})
        post = await server.admin_create_announcement(
            server.AdminCreateAnnouncementIn(title="Update", body="Full message", request_id=uuid.uuid4()), ADMIN)
        assert await db.notifications.find_one({"user_id": "a", "announcement_id": post["id"]})
        assert await db.notification_jobs.count_documents({}) == 0

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_sos_concurrent_retry_ownership_and_response(replica, monkeypatch):
    async def scenario(db):
        manager = {"id": "manager", "email": "manager@example.invalid", "phone": "+12025550123",
                   "role": "admin", "access_status": "active", "manager_permissions": ["sos.manage"]}
        await db.users.insert_many([manager, {**manager, "id": "other", "email": "other@example.invalid"}])
        await db.sites.update_one({"id": "site"}, {"$set": {"assignment_scope": "selected", "manager_ids": ["manager"]}})
        await db.timeclock.insert_one({"user_id": "a", "site_id": "site", "clock_out": None})
        guard = {"id": "a", "full_name": "A"}
        other = {"id": "b", "full_name": "B"}
        body = server.SOSIn(request_id=uuid.uuid4(), latitude=0, longitude=-79, message="Test alert")
        responses = await asyncio.gather(*(server.trigger_sos(body, guard) for _ in range(5)))
        alert = responses[0]
        assert all(response == alert for response in responses)
        assert alert["location_available"] and alert["dispatch"] == "queued"
        assert "request_id" not in alert and "_id" not in alert
        alert_id = alert["id"]
        assert await db.sos_alerts.count_documents({}) == await db.incidents.count_documents({}) == 1
        assert await db.notification_jobs.count_documents({}) == 2
        assert set(await db.notification_jobs.distinct("idempotency_key")) == {
            f"sos:{alert_id}:email:manager", f"sos:{alert_id}:sms:manager"}
        assert await db.notifications.count_documents({}) == 2
        assert not await db.notifications.find_one({"user_id": "other"})
        with pytest.raises(HTTPException) as conflict:
            await server.trigger_sos(body.model_copy(update={"message": "other"}), guard)
        assert conflict.value.status_code == 409
        with pytest.raises(HTTPException) as denied:
            await server.own_sos_status(alert_id, other)
        assert denied.value.status_code == 404
        assert (await server.trigger_sos(body, other))["id"] != alert_id
        assert await server.acknowledge_sos(alert_id, manager) == {"acknowledged": True}
        assert await server.acknowledge_sos(alert_id, manager) == {"acknowledged": True}
        assert (await server.trigger_sos(body, guard))["status"] == "acknowledged"
        assert await server.resolve_sos(alert_id, manager) == {"resolved": True}
        assert await server.resolve_sos(alert_id, manager) == {"resolved": True}
        assert (await server.trigger_sos(body, guard))["status"] == "resolved"
        assert await db.notifications.count_documents({"sos_alert_id": alert_id, "user_id": "a"}) == 3
        assert await db.notification_jobs.count_documents({"kind": "push"}) == 2
        status = await server.own_sos_status(alert_id, guard)
        assert status["location_available"] and status["status"] == "resolved"
        assert set(status).isdisjoint({"message", "latitude", "longitude", "request_id", "user_name"})
        assert all("request_id" not in row for row in (await server.sos_history(manager))["alerts"])

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_sos_history_paging_and_filters_stay_within_manager_scope(replica, monkeypatch):
    async def scenario(db):
        await db.sites.update_one({"id": "site"}, {"$set": {"assignment_scope": "selected", "manager_ids": ["manager"]}})
        # Last half hour of the Toronto spring-forward day. Newest first, including timestamp ties.
        row = {"status": "resolved", "site_id": "site", "created_at": "2026-03-09T03:30:00+00:00",
               "user_name": "A+B", "employee_number": "GUARD-123", "message": "Gate check"}
        await db.sos_alerts.insert_many([{**row, "id": f"sample-{n:03}"} for n in range(101)] + [
            {**row, "id": "outside", "site_id": "other-site"},
            {**row, "id": "pending", "status": "active"},
            {**row, "id": "ack", "acknowledged_at": row["created_at"]},
            {**row, "id": "tomorrow", "created_at": "2026-03-09T04:00:00+00:00"},
        ])
        request = server.SOSHistoryRequest(query="a+b", response="direct", day="2026-03-08", limit=100)
        page = await server.resolved_sos_directory(request, ADMIN)
        assert len(page["alerts"]) == 100 and page["next_cursor"] == "sample-001"
        request.before = page["next_cursor"]
        last = await server.resolved_sos_directory(request, ADMIN)
        assert [r["id"] for r in last["alerts"]] == ["sample-000"] and last["next_cursor"] is None
        for query in ("guard-123", "gate check"):
            result = await server.resolved_sos_directory(
                server.SOSHistoryRequest(query=query, response="acknowledged"), ADMIN)
            assert [r["id"] for r in result["alerts"]] == ["ack"]
        with pytest.raises(HTTPException) as denied:
            await server.sos_history(ADMIN, before="outside")
        assert denied.value.status_code == 404

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_sos_failed_commit_leaves_no_partial_delivery(replica, monkeypatch):
    async def scenario(db):
        await db.users.insert_one({"id": "manager", "email": "manager@example.invalid", "role": "admin",
                                   "access_status": "active", "manager_permissions": ["sos.manage"]})
        guard = {"id": "a", "full_name": "A"}
        body = server.SOSIn(request_id=uuid.uuid4())
        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("inbox failure")))
            with pytest.raises(RuntimeError, match="inbox failure"):
                await server.trigger_sos(body, guard)
        for collection in [db.sos_alerts, db.incidents, db.notification_jobs, db.notifications]:
            assert await collection.count_documents({}) == 0
        alert = await server.trigger_sos(body, guard)
        assert not alert["location_available"] and alert["dispatch"] == "queued"
        with monkeypatch.context() as patch:
            patch.setattr(server, "enqueue_job", AsyncMock(side_effect=RuntimeError("queue failure")))
            with pytest.raises(RuntimeError, match="queue failure"):
                await server.acknowledge_sos(alert["id"], ADMIN)
        assert (await server.own_sos_status(alert["id"], guard))["status"] == "active"
        assert await db.notifications.count_documents({"user_id": "a"}) == 1
        await db.users.update_one({"id": "manager"}, {"$unset": {"email": ""}})
        assert (await server.trigger_sos(server.SOSIn(), guard))["dispatch"] == "portal_only"
        await db.users.update_one({"id": "manager"}, {"$set": {"manager_permissions": []}})
        assert (await server.trigger_sos(server.SOSIn(), guard))["dispatch"] == "unassigned"

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_approval_feed_requires_continuous_history_across_pages_and_restores(replica, monkeypatch):
    async def scenario(db):
        async def read(after):
            return await server.master_approvals(after, ADMIN)

        assert await read(0) == {"checkpoint": None, "latest_sequence": 0, "rows": [], "more": False}
        await db.master_approvals.insert_many([
            {"entry_id": str(i), "sequence": i, "hours": 8, "internal_note": "private"}
            for i in range(1, 103)
        ])
        await db.master_counters.insert_one({"_id": "approved", "value": 102})
        first = await read(0)
        assert len(first["rows"]) == 100 and first["more"] and first["latest_sequence"] == 102
        second = await read(100)
        assert first["rows"][-1] == second["checkpoint"] == {"entry_id": "100", "sequence": 100, "hours": 8}
        assert [row["sequence"] for row in second["rows"]] == [101, 102] and not second["more"]
        assert await read(102) == {"checkpoint": second["rows"][-1], "rows": [], "more": False,
                                   "latest_sequence": 102}
        with pytest.raises(HTTPException) as behind:
            await read(103)
        assert behind.value.status_code == 409
        await db.master_approvals.delete_one({"sequence": 101})
        for cursor in (100, 101):
            with pytest.raises(HTTPException) as missing:
                await read(cursor)
            assert missing.value.status_code == 503
        await db.master_approvals.delete_one({"sequence": 102})
        with pytest.raises(HTTPException) as mismatch:
            await read(100)
        assert mismatch.value.status_code == 503

    exercise(replica, monkeypatch, scenario)


def test_notification_failure_review(replica, monkeypatch):
    from notification_reviews import Decision, Directory, PAGE_SIZE
    from pydantic import ValidationError

    actor = {"id": str(uuid.uuid4()), "name": "Director"}
    pending = Directory(role="director")
    history = Directory(role="director", view="reviewed")
    with pytest.raises(ValidationError):
        Directory(role="board")
    with pytest.raises(ValidationError):
        Decision(role="director", failed_at="today", confirmed=False, outcome="no_action")

    async def scenario(db):
        with pytest.raises(HTTPException):
            await server.require_review_actor({"id": "control-panel-service", "name": "Service"})
        send = AsyncMock(side_effect=RuntimeError("private-sentinel"))
        monkeypatch.setattr(worker.notif, "send_email", send)
        job = jobs.job_document("email", {"to": "private-sentinel", "subject": "test", "html": "test"},
                                "private-sentinel")
        job["attempts"] = worker.MAX_ATTEMPTS - 1
        await db.notification_jobs.insert_one(job)
        await worker.process_job(db, await worker.claim_job(db), None)
        found = await db.notification_jobs.find_one({"id": job["id"]})
        assert found["status"] == "dead" and "payload" not in found
        await db.notification_jobs.update_one({"id": job["id"]}, {"$set": {"last_error": "private-sentinel"}})
        other = [{**jobs.job_document("push", {}), "status": state, "updated_at": found["updated_at"]}
                 for state in ("queued", "processing", "recovery_hold", "suppressed", "completed")]
        await db.notification_jobs.insert_many(other)
        assert (await server.collect_delivery_metrics())[::2] == (1, 1)
        page = await server.notification_failures(pending, actor)
        assert page["pending"] == 1 and page["items"][0]["send_errors"] == worker.MAX_ATTEMPTS
        assert "private-sentinel" not in str(page)
        job_id = uuid.UUID(job["id"])
        decision = Decision(role="director", failed_at=found["updated_at"], confirmed=True, outcome="no_action")
        for candidate in [job, *other]:
            with pytest.raises(HTTPException) as error:
                await server.review_notification_failure(
                    uuid.UUID(candidate["id"]), decision.model_copy(update={"failed_at": candidate["updated_at"]}), actor)
            assert error.value.status_code == 409
        # Force a real duplicate-key failure on the second write of the transaction.
        from pymongo.errors import DuplicateKeyError
        await db.access_audit.create_index("job_id", unique=True)
        await db.access_audit.insert_one({"job_id": job["id"]})
        with pytest.raises(DuplicateKeyError):
            await server.review_notification_failure(job_id, decision, actor)
        await db.access_audit.delete_one({"job_id": job["id"]})
        assert (await server.notification_failures(pending, actor))["pending"] == 1
        results = await asyncio.gather(*(server.review_notification_failure(job_id, decision, actor)
                                         for _ in range(2)), return_exceptions=True)
        assert results.count({"status": "reviewed"}) == 1
        assert [r.status_code for r in results if isinstance(r, HTTPException)] == [409]
        saved = await db.notification_jobs.find_one({"id": job["id"]})
        assert saved["status"] == "dead" and saved["purge_at"] == found["purge_at"]
        assert saved["attempts"] == worker.MAX_ATTEMPTS
        send.assert_awaited_once()
        assert (await server.collect_delivery_metrics())[::2] == (0, 1)
        audit = await db.access_audit.find({"job_id": job["id"]}).to_list(None)
        assert len(audit) == 1 and audit[0]["actor"] == actor and "private-sentinel" not in str(audit)
        reviewed = await server.notification_failures(history, actor)
        assert reviewed["items"][0]["review"]["by"] == actor["name"]
        assert actor["id"] not in str(reviewed) and "private-sentinel" not in str(reviewed)
        await db.notification_jobs.insert_many([
            {**jobs.job_document("push", {}), "status": "dead", "phase": "receipts",
             "updated_at": found["updated_at"], "accepted_count": 3, "receipt_ok": 2, "receipt_errors": 1}
            for _ in range(PAGE_SIZE + 1)])
        first = await server.notification_failures(pending, actor)
        last = await server.notification_failures(Directory(role="director", page=99), actor)
        assert first["pages"] == last["page"] == 2
        assert len({r["id"] for r in first["items"] + last["items"]}) == PAGE_SIZE + 1
        assert last["items"][0]["receipt_errors"] == 1

    exercise(replica, monkeypatch, scenario)


def test_clock_action_cannot_follow_a_guard_into_another_shift(replica, monkeypatch):
    async def scenario(db):
        guard = {"id": "a"}
        other = {"id": "b"}
        point = {"latitude": 43, "longitude": -79}
        stamp = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        # Existing installations can have active entries without a revision.
        await db.timeclock.insert_many([
            {"id": name, "user_id": user, "clock_in": stamp, "clock_out": None,
             "selfie_in_media": {"storage_key": "private"}, "breaks": []}
            for name, user in [("first", "a"), ("other", "b")]
        ])
        first = {"timeclock_id": "first", "expected_revision": 0}
        assert (await server.timeclock_status(guard))["active"]["revision"] == 0
        out = server.ClockOutIn(**first, **point)
        pause = server.BreakIn(**first, action="start")
        for operation, body in [(server.clock_out, out), (server.break_action, pause)]:
            with pytest.raises(HTTPException) as error:
                await operation(body, other)
            assert error.value.status_code == 409
        # A break and a clock-out from the same screen cannot both commit.
        results = await asyncio.gather(server.break_action(pause, guard), server.clock_out(out, guard),
                                       return_exceptions=True)
        assert [e.status_code for e in results if isinstance(e, HTTPException)] == [409]
        if isinstance(results[1], HTTPException):
            await server.clock_out(out.model_copy(update={"expected_revision": 1}), guard)
        saved = await db.timeclock.find_one({"id": "first"})
        assert saved["clock_out"] and saved["hours_worked"] == 1
        await db.timeclock.insert_one({"id": "second", "user_id": "a", "clock_in": stamp,
                                       "clock_out": None, "revision": 0, "breaks": []})
        for operation, body in [(server.clock_out, out), (server.break_action, pause)]:
            with pytest.raises(HTTPException) as error:
                await operation(body, guard)
            assert error.value.status_code == 409
        status = await server.timeclock_status(guard, "first")
        assert status["active"]["id"] == "second" and not status["active"]["breaks"]
        assert status["completed"] == {k: saved[k] for k in ("id", "clock_out", "hours_worked")}
        assert (await server.timeclock_status(other, "first"))["completed"] is None
        assert (await server.timeclock_status(guard, "second"))["completed"] is None
        assert saved == await db.timeclock.find_one({"id": "first"})

    exercise(replica, monkeypatch, scenario)


def test_incident_retries_and_atomic_review(replica, monkeypatch):
    async def scenario(db):
        await db.incidents.insert_many([{"id": "old", "user_id": "a"}, {"id": "sos", "user_id": "a"}])
        guard = {"id": "a", "role": "employee", "full_name": "Guard A"}
        manager = {**ADMIN, "full_name": "Manager"}
        await db.timeclock.insert_one({"user_id": "a", "clock_out": None, "site_id": "site"})
        body = server.IncidentIn(
            request_id=uuid.uuid4(), type="incident", description="Gate needs repair", attested=True,
            photos=["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="],
        )
        files = set()
        both_uploaded = asyncio.Event()

        async def store(path, data):
            files.add(path)
            if len(files) == 2:
                both_uploaded.set()
            await asyncio.wait_for(both_uploaded.wait(), timeout=5)
            return {"id": "photo", "storage_key": path}

        monkeypatch.setattr(server, "store_private_image", store)
        monkeypatch.setattr(server.storage, "delete", AsyncMock(side_effect=files.remove))
        monkeypatch.setattr(server, "scan_upload_or_reject", AsyncMock())
        first, second = await asyncio.gather(*(server.create_incident(body, guard) for _ in range(2)))
        assert first == second and first["site_id"] == "site"
        assert not {"request_id", "request_digest", "photo_media"}.intersection(first)
        report = first["id"]
        assert files == {f"incidents/{report}"}
        await db.timeclock.delete_many({})
        assert await server.create_incident(body, guard) == first
        with pytest.raises(HTTPException) as changed:
            await server.create_incident(body.model_copy(update={"photos": []}), guard)
        assert changed.value.status_code == 409
        with pytest.raises(HTTPException) as wrong_site:
            await server.create_incident(body.model_copy(update={"site_id": "site"}), {**guard, "id": "b"})
        assert wrong_site.value.status_code == 403
        other = await server.create_incident(body.model_copy(update={"photos": []}), {**guard, "id": "b"})
        assert other["id"] != report
        assert await db.incidents.count_documents({"request_id": str(body.request_id)}) == 2
        review = server.IncidentStatusIn(status="resolved", note="Gate repaired", expected_revision=0)
        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("offline")))
            with pytest.raises(RuntimeError, match="offline"):
                await server.apply_incident_review(report, review, manager)
        assert await server.get_incident(report, guard) == first
        assert await db.notification_jobs.count_documents({}) == 0
        results = await asyncio.gather(*(
            server.apply_incident_review(report, review, manager, review_notes="Private note") for _ in range(2)
        ), return_exceptions=True)
        assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 1
        saved, = [r for r in results if isinstance(r, dict)]
        assert saved["revision"] == 1 and len(saved["audit_trail"]) == 1
        assert "request_digest" not in saved and "request_id" not in saved
        replay = await server.create_incident(body, guard)
        assert replay == await server.get_incident(report, guard)
        assert "Private note" not in str(replay)
        notice, = await db.notifications.find({}).to_list(10)
        assert notice["user_id"] == "a" and notice["link"] == f"/incidents/{report}"
        assert "Gate repaired" in notice["body"] and "Private note" not in str(notice)
        job, = await db.notification_jobs.find({}).to_list(10)
        assert job["kind"] == "push" and job["payload"] == {"recipients": ["a"]}

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_acknowledgement_tracks_current_shift_and_guard(replica, monkeypatch):
    async def scenario(db):
        sid = (await assign("a"))["id"]
        await db.shifts.update_one({"id": sid}, {"$unset": {"instructions_revision": ""}})
        assert (await server.get_shift(sid, {"id": "a"}))["instructions_revision"] == 0

        def ack(revision, uid="a"):
            return server.acknowledge_instructions(
                sid, server.ShiftRevisionIn(expected_revision=revision), {"id": uid})

        async def edit(**changes):
            revision = (await db.shifts.find_one({"id": sid})).get("instructions_revision", 0)
            return await server.admin_update_shift(sid, server.AdminUpdateShiftIn(expected_revision=revision, **changes), ADMIN)

        first, retry = await asyncio.gather(ack(0), ack(0))
        assert first == retry and first["acknowledged_at"]
        updated = await edit(notes="Use north gate")
        assert updated["instructions_revision"] == 1 and not updated["instructions_acknowledged"]
        assert "instructions_acknowledged_at" not in updated
        with pytest.raises(HTTPException) as stale:
            await ack(0)
        assert stale.value.status_code == 409
        result, updated = await asyncio.gather(ack(1), edit(notes="Use east gate"), return_exceptions=True)
        assert isinstance(result, dict) or isinstance(result, HTTPException) and result.status_code == 409
        current = await server.get_shift(sid, {"id": "a"})
        assert current["instructions_revision"] == 2 and not current["instructions_acknowledged"]
        assert "instructions_acknowledged_at" not in current
        await ack(2)
        assert (await edit(notes="Use east gate"))["instructions_acknowledged"]
        await edit(user_id="b")
        with pytest.raises(HTTPException) as reassigned:
            await ack(3)
        assert reassigned.value.status_code == 404
        await ack(3, "b")
        cancelled = await edit(status="cancelled")
        assert "instructions_acknowledged_at" not in cancelled
        with pytest.raises(HTTPException) as conflict:
            await ack(cancelled["instructions_revision"], "b")
        assert conflict.value.status_code == 409
    exercise(replica, monkeypatch, scenario)


def test_dashboard_refresh_budget_is_per_account(replica, monkeypatch):
    from slowapi.errors import RateLimitExceeded
    from starlette.requests import Request

    async def scenario(db):
        async def refresh(uid):
            request = Request({"type": "http", "method": "GET", "path": "/api/dashboard", "headers": [],
                               "client": ("127.0.0.1", 1234), "app": server.app})
            request.state.authenticated_user_id = uid
            request.state.session_id = uuid.uuid4().hex
            await server.dashboard(request, user={"id": uid})

        uid = uuid.uuid4().hex
        for _ in range(60):
            await refresh(uid)
        with pytest.raises(RateLimitExceeded):
            await refresh(uid)
        await refresh(uuid.uuid4().hex)
    exercise(replica, monkeypatch, scenario)


def test_shift_notice_rollback_and_stale_manager_conflict(replica, monkeypatch):
    async def scenario(db):
        async def inbox(uid):
            return (await server.get_notifications({"id": uid}))["notifications"]

        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "enqueue", AsyncMock(side_effect=RuntimeError("queue unavailable")))
            with pytest.raises(RuntimeError):
                await assign("a")
        assert not await db.shifts.count_documents({})
        assert not await db.notifications.count_documents({})
        assert not await db.notification_jobs.count_documents({})
        shift = await assign("a")
        sid = shift["id"]
        receipt, = await inbox("a")
        assert receipt["shift_id"] == sid and receipt["shift_revision"] == 0
        await server.mark_notification_read(receipt["id"], {"id": "a"})

        async def change(revision, **fields):
            return await server.admin_update_shift(
                sid, server.AdminUpdateShiftIn(expected_revision=revision, **fields), ADMIN)

        # Resubmitting equivalent wall-clock values does not trigger a new notice.
        same = await change(0, start=START, end=END, notes="")
        assert same["instructions_revision"] == 0 and len(await inbox("a")) == 1
        results = await asyncio.gather(change(0, notes="private gate A"), change(0, notes="private gate B"),
                                       return_exceptions=True)
        assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 1
        alerts = await inbox("a")
        assert len(alerts) == 2 and "private gate" not in str(alerts)
        stale, = [a for a in alerts if a["id"] == receipt["id"]]
        assert stale["read"] and stale["open_schedule"] and "shift_id" not in stale
        fresh, = [a for a in alerts if a.get("shift_id") == sid]
        assert fresh["title"] == "Shift updated" and fresh["shift_revision"] == 1
        with pytest.raises(HTTPException) as stale_delete:
            await server.admin_delete_shift(sid, 0, ADMIN)
        assert stale_delete.value.status_code == 409

        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("inbox unavailable")))
            with pytest.raises(RuntimeError):
                await change(1, user_id="b")
        assert await db.shifts.find_one({"id": sid, "user_id": "a", "instructions_revision": 1})
        assert len(await inbox("a")) == 2 and not await inbox("b")
        await change(1, user_id="b")
        prior = await inbox("a")
        assert len(prior) == 3 and all("shift_id" not in a for a in prior)
        removed, = [a for a in prior if a["title"] == "Shift reassigned"]
        assert removed["former_start"] == shift["start"] and "shift_start" not in removed
        new, = await inbox("b")
        assert new["shift_id"] == sid and new["shift_revision"] == 2
        await change(2, status="cancelled")
        cancelled = await inbox("b")
        assert len(cancelled) == 2 and all("shift_id" not in a for a in cancelled)
        assert any(a["title"] == "Shift cancelled" for a in cancelled)
        await server.admin_delete_shift(sid, 3, ADMIN)
        assert len(await inbox("b")) == 2
        pushes = await db.notification_jobs.find({"kind": "push"}).to_list(10)
        assert len(pushes) == 5
        assert all(set(job["payload"]) == {"recipients"} for job in pushes)
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_waitlist_and_swap_receipts_follow_actual_assignment(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        original = await server.claim_shift(source["id"], CLAIM, {"id": "a"})
        await server.claim_shift(source["id"], JOIN, {"id": "b"})
        assert not await db.notifications.find_one({"user_id": "b"})
        await server.cancel_claim(source["id"], cancel_request(original["shift_id"]), {"id": "a"})
        promoted = await db.shifts.find_one({"user_id": "b"})
        assert await db.notifications.find_one({"user_id": "b", "title": "Waitlist spot confirmed",
                                                "shift_id": promoted["id"]})
        swap = await server.request_swap(promoted["id"], server.SwapRequestIn(), {"id": "b", "full_name": "B"})
        await server.volunteer_swap(swap["id"], {"id": "c", "full_name": "C"})
        await server.admin_swap_decision(swap["id"], server.SwapActionIn(action="approve"), ADMIN)
        for uid in "ab":
            assert all("shift_id" not in receipt for receipt in
                       (await server.get_notifications({"id": uid}))["notifications"])
        receipt, = (await server.get_notifications({"id": "c"}))["notifications"]
        assert receipt["shift_id"] == promoted["id"] and receipt["shift_revision"] == 1
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_inbox_history_and_scoped_read_boundary(replica, monkeypatch):
    async def scenario(db):
        owner, other = {"id": "a"}, {"id": "b"}
        stamp = server.iso(server.now_utc())
        await db.notifications.insert_many([{
            "id": f"msg{i:03}", "created_at": stamp, "user_id": "a", "read": i % 3 == 0,
        } for i in range(158)])
        await db.notifications.insert_one({"id": "other", "user_id": "b", "created_at": stamp, "read": False})
        for unread in (True, False):
            before, seen = None, []
            while True:
                page = await server.get_notifications(owner, 23, before, unread)
                seen.extend(item["id"] for item in page["notifications"])
                before = page["next_cursor"]
                if not before:
                    break
                assert before == seen[-1] and len(seen) <= 158
            assert seen == [f"msg{i:03}" for i in reversed(range(158)) if not unread or i % 3]
        for request in (server.get_notifications(other, before="msg157"),
                        server.mark_notification_read("msg157", other),
                        server.mark_all_notifications_read(other, through="msg157")):
            with pytest.raises(HTTPException) as err:
                await request
            assert err.value.status_code == 404
        await server.mark_notification_read("msg156", owner)
        await db.notifications.insert_one({"id": "msg158", "user_id": "a", "created_at": stamp, "read": False})
        await server.mark_all_notifications_read(owner, through="msg157")
        assert (await server.get_unread_count(owner))["count"] == 1
        assert (await server.get_unread_count(other))["count"] == 1
        assert (await server.get_notifications(owner, unread_only=True))["notifications"][0]["id"] == "msg158"
    exercise(replica, monkeypatch, scenario)


def test_announcement_publish_ack_withdraw_and_retry(replica, monkeypatch):
    async def scenario(db):
        owner, other = {"id": "a"}, {"id": "b"}
        await db.users.update_one({"id": "c"}, {"$set": {"access_status": "disabled"}})
        await db.shifts.insert_many([
            {"id": str(i), "user_id": uid, "status": state, "site_id": "site",
             "end": server.iso(server.now_utc() + timedelta(days=offset)), "project_id": project}
            for i, (uid, state, offset, project) in enumerate([
                ("a", "scheduled", 1, None), ("a", "active", 1, None), ("b", "scheduled", -1, None),
                ("b", "cancelled", 1, None), ("b", "scheduled", 1, "unassigned"), ("c", "active", 1, None),
            ])
        ])
        body = server.AdminCreateAnnouncementIn(title="Update", body="Full message", site_id="site",
                                                request_id=uuid.uuid4())
        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("offline")))
            with pytest.raises(RuntimeError):
                await server.admin_create_announcement(body, ADMIN)
        assert await db.announcements.count_documents({}) == 0
        post = await server.admin_create_announcement(body, ADMIN)
        assert post == await server.admin_create_announcement(body, ADMIN)
        assert post["total_guards"] == 1
        for changed in ({"title": "Changed"}, {"site_id": None}):
            with pytest.raises(HTTPException) as err:
                await server.admin_create_announcement(body.model_copy(update=changed), ADMIN)
            assert err.value.status_code == 409
        aid = post["id"]
        assert await db.notification_jobs.count_documents({}) == 2
        receipt, = (await server.get_notifications(owner))["notifications"]
        assert receipt["announcement_id"] == aid
        assert (await server.announcements(other, announcement_id=aid))["announcements"] == []
        with pytest.raises(HTTPException) as err:
            await server.ack_announcement(aid, other)
        assert err.value.status_code == 404
        for _ in range(2):
            assert (await server.ack_announcement(aid, owner))["read_count"] == 1
        assert (await server.get_unread_count(owner))["count"] == 0
        item, = (await server.admin_list_announcements(ADMIN))["announcements"]
        assert item["read_count"] == 1 and "read_by" not in item and "recipient_ids" not in item
        email = await db.notification_jobs.find_one({"kind": "email"})
        send = AsyncMock(return_value=True)
        monkeypatch.setattr(server.notif, "send_email", send)
        await worker.deliver(email, None, db)
        assert aid in send.await_args.args[2]
        await db.users.update_one(owner, {"$set": {"email": "changed@example.com"}})
        with pytest.raises(worker.Suppressed):
            await worker.deliver(email, None, db)
        await server.admin_delete_announcement(aid, ADMIN)
        for kind in ["push", "email"]:
            with pytest.raises(worker.Suppressed):
                await worker.deliver(await db.notification_jobs.find_one({"kind": kind}), None, db)
        send.assert_awaited_once()
        assert not (await server.announcements(owner))["announcements"]
        assert not (await server.admin_list_announcements(ADMIN))["announcements"]
        receipt, = (await server.get_notifications(owner))["notifications"]
        assert receipt["title"] == "Announcement withdrawn" and "announcement_id" not in receipt
        with pytest.raises(HTTPException) as err:
            await server.admin_create_announcement(body, ADMIN)
        assert err.value.status_code == 409
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_timeclock_beyond_first_200_entries_and_project_scope(replica, monkeypatch):
    async def scenario(db):
        await db.users.update_one({"id": "b"}, {"$set": {"full_name": "River (R.)"}})
        await db.projects.insert_one({"id": "hidden", "name": "Hidden", "assignment_scope": "selected",
                                      "site_id": "site", "manager_ids": ["other"]})
        await db.timeclock.insert_many([{
            "id": f"c{i:03}", "user_id": "b" if i == 0 else "a", "clock_in": START,
            "clock_out": END, "hours_worked": 8, "site_id": "site",
            "project_id": "hidden" if i == 7 else None,
            "master_approved_at": END if i > 0 else None,
            "selfie_in_media": {"storage_key": "private"}, "last_ping_lat": 42,
            "clock_in_lat": 42, "notes": "internal reason", "adjusted_by": "manager",
        } for i in range(254)])
        page = await server.admin_list_timeclock(ADMIN)
        assert len(page["entries"]) == 200 and page["next_cursor"]
        older = await server.admin_list_timeclock(ADMIN, before=page["next_cursor"])
        assert len(older["entries"]) == 53 and not older["next_cursor"]
        seen = [e["id"] for e in page["entries"] + older["entries"]]
        assert len(set(seen)) == 253 and "c007" not in seen
        for query in [{"search": "river (r.)"}, {"state": "pending", "search": "Site"}, {"user_id": "b"}]:
            result = await server.admin_list_timeclock(ADMIN, **query)
            item, = result["entries"]
            assert item["id"] == "c000" and item["selfie_captures"] == ["clock-in"]
            assert "storage_key" not in str(item) and "clock_in_lat" not in item
        assert not (await server.admin_list_timeclock(ADMIN, search=".*"))["entries"]
        assert not (await server.admin_list_timeclock(ADMIN, search="Hidden"))["entries"]
        with pytest.raises(HTTPException) as denied:
            await server.admin_list_timeclock(ADMIN, before="c007")
        assert denied.value.status_code == 404
        with pytest.raises(HTTPException) as denied:
            await server.manager_time_adjustments("c007", ADMIN)
        assert denied.value.status_code == 403
        guard = {"id": "a"}
        first = await server.timeclock_history(guard, limit=3)
        second = await server.timeclock_history(guard, limit=3, before=first["next_cursor"])
        assert [e["id"] for e in first["entries"] + second["entries"]] == [f"c{i}" for i in range(253, 247, -1)]
        assert not any(key in str(first) for key in ("storage_key", "notes", "adjusted_by", "lat", "selfie"))
        assert not (await server.timeclock_history(guard, entry_id="c000"))["entries"]
    exercise(replica, monkeypatch, scenario)


def test_timeclock_corrections_preserve_breaks_notify_and_lock(replica, monkeypatch):
    async def scenario(db):
        owner = {"id": "a"}
        await db.timeclock.insert_one({"id": "clock", "user_id": "a", "site_id": "site", "shift_id": "duty",
                                       "clock_in": "2024-12-10T13:00:00+00:00", "revision": 0,
                                       "clock_out": "2024-12-10T21:00:00+00:00", "hours_worked": 7.5,
                                       "breaks": [{"start": "2024-12-10T15:00:00+00:00",
                                                   "end": "2024-12-10T15:30:00+00:00"}]})
        await db.shifts.insert_one({"id": "duty", "user_id": "a", "status": "completed", "hours_worked": 7.5})
        async def change(revision=0, reason="Signed log", **fields):
            body = server.AdminUpdateTimeclockIn(expected_revision=revision, notes=reason, **fields)
            return await server.admin_update_timeclock("clock", body, ADMIN)
        for request in (change(reason="  ", hours_worked=7), change(clock_in="2024-12-10T16:00:00Z"),
                        change(None, hours_worked=7), change(hours_worked=7, clock_out="2024-12-10T20:00:00Z")):
            with pytest.raises(HTTPException) as err:
                await request
            assert err.value.status_code in (409, 422)
        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("offline")))
            with pytest.raises(RuntimeError):
                await change(hours_worked=7)
        assert await db.timeclock_adjustments.count_documents({}) == 0
        assert (await db.shifts.find_one({"id": "duty"}))["hours_worked"] == 7.5
        result = await change(clock_out="2024-12-10T21:15:00Z")
        assert result["hours_worked"] == 7.75 and result["revision"] == 1
        await change(1, "Confirmed by dispatch")
        assert await db.notifications.count_documents({"timeclock_id": "clock"}) == 1
        assert len((await server.manager_time_adjustments("clock", ADMIN))["changes"]) == 2
        change_row, = (await server.guard_time_adjustments("clock", owner))["changes"]
        assert change_row["before"]["hours_worked"] == 7.5 and change_row["after"]["hours_worked"] == 7.75
        assert "reason" not in change_row and "changed_by_name" not in change_row
        with pytest.raises(HTTPException) as denied:
            await server.guard_time_adjustments("clock", {"id": "b"})
        assert denied.value.status_code == 404
        approval = server.ApproveTimeIn(expected_revision=2)
        with monkeypatch.context() as patch:
            patch.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("offline")))
            with pytest.raises(RuntimeError):
                await server.approve_time("clock", approval, ADMIN)
        assert await db.master_approvals.count_documents({}) == 0
        await server.approve_time("clock", approval, ADMIN)
        assert not (await server.admin_list_timeclock(ADMIN, state="pending"))["entries"]
        assert (await server.timeclock_history(owner))["entries"][0]["master_approved_at"]
        assert (await db.master_approvals.find_one({"entry_id": "clock"}))["hours"] == 7.75
        for request in (change(3, hours_worked=7), server.approve_time("clock", approval, ADMIN)):
            with pytest.raises(HTTPException) as conflict:
                await request
            assert conflict.value.status_code == 409
        assert await db.master_approvals.count_documents({}) == 1
        assert await db.notifications.count_documents({"user_id": "a", "timeclock_id": "clock"}) == 2
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_incident_pages_and_reviewer_privacy(replica, monkeypatch):
    async def scenario(db):
        manager = {**ADMIN, "role": "admin", "manager_permissions": ["incidents.manage"],
                   "full_name": "Reviewer", "access_status": "active", "email": "m@example.invalid"}
        other = {**manager, "id": "other", "email": "o@example.invalid"}
        guard = {"id": "a", "role": "employee", "full_name": "Guard A"}
        await db.users.insert_many([manager.copy(), other.copy()])
        await db.projects.insert_one({"id": "event", "name": "Event", "site_id": "site",
                                      "assignment_scope": "selected", "manager_ids": ["manager"]})
        base = {"user_id": "a", "site_id": "site", "status": "open", "created_at": START, "severity": "high"}
        await db.incidents.insert_many([{**base, "id": f"i{i:03}"} for i in range(201)] +
                                       [{**base, "id": "private", "project_id": "event", "review_notes": "Earlier note"}])
        page = await server.admin_list_incidents(other, "unresolved", severity="high", search="Site")
        assert len(page["incidents"]) == 200
        last = await server.admin_list_incidents(other, "unresolved", before=page["next_cursor"])
        assert [row["id"] for row in last["incidents"]] == ["i000"] and not last["next_cursor"]
        with pytest.raises(HTTPException) as denied:
            await server.admin_list_incidents(other, before="private")
        assert denied.value.status_code == 404
        first = await server.list_incidents(guard)
        second = await server.list_incidents(guard, before=first["next_cursor"])
        assert len(first["incidents"]) == len(second["incidents"]) == 50
        assert not {row["id"] for row in first["incidents"]}.intersection(row["id"] for row in second["incidents"])
        with pytest.raises(HTTPException) as denied:
            await server.list_incidents({"id": "b"}, before=first["next_cursor"])
        assert denied.value.status_code == 404
        detail = await server.get_incident("private", manager)
        assert detail["reviewers"] == [{"id": "manager", "full_name": "Reviewer"}]
        review = server.IncidentStatusIn(status="open", expected_revision=0, internal_note="Private review",
                                         assigned_to="other")
        with pytest.raises(HTTPException) as denied:
            await server.apply_incident_review("private", review, manager)
        assert denied.value.status_code == 409
        record = await server.apply_incident_review("private", review.model_copy(update={"assigned_to": "manager"}), manager)
        assert [event["note"] for event in record["internal_history"]] == ["Earlier note", "Private review"]
        assert await db.notifications.count_documents({}) == 0
        mine = await server.admin_list_incidents(manager, mine=True, search="Event")
        assert [row["id"] for row in mine["incidents"]] == ["private"]
        assert "Private review" not in str(mine)
        for response in (await server.get_incident("private", guard), await server.list_incidents(guard)):
            assert "Private review" not in str(response) and "Earlier note" not in str(response)
            assert "assigned_to" not in str(response)
        await server.apply_incident_review("private", server.IncidentStatusIn(
            status="resolved", note="Completed", assigned_to=None, expected_revision=1), manager)
        assert not (await server.admin_list_incidents(manager, mine=True))["incidents"]
        assert (await server.get_incident("private", guard))["audit_trail"][0]["note"] == "Completed"
        assert await db.notifications.count_documents({"user_id": "a"}) == 1

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_sos_details_stay_out_of_incident_reports(replica, monkeypatch):
    async def scenario(db):
        manager = {**ADMIN, "role": "admin", "manager_permissions": ["incidents.manage"]}
        guard = {"id": "a", "role": "employee", "full_name": "Guard A"}
        alert = await server.trigger_sos(server.SOSIn(request_id=uuid.uuid4(), latitude=43.321,
                                                     longitude=-79.456, message="Private SOS message"), guard)
        report = await db.incidents.find_one({"sos_alert_id": alert["id"]})
        assert "Private SOS message" not in str(report) and "43.321" not in str(report)
        assert await db.sos_alerts.find_one({"id": alert["id"], "message": "Private SOS message", "latitude": 43.321})
        await db.incidents.update_one({"id": report["id"]}, {"$set": {
            "description": "SOS ALERT triggered by A. GPS: 43.321. Private SOS message", "latitude": 43.321}})
        for response in (await server.get_incident(report["id"], manager), await server.list_incidents(guard),
                         await server.admin_list_incidents(manager), await server.get_incident(report["id"], guard),
                         await server.apply_incident_review(report["id"], server.IncidentStatusIn(
                             status="under_review", expected_revision=0), manager)):
            assert "Private SOS message" not in str(response) and "43.321" not in str(response)
            assert "sos_alert_id" not in str(response)

    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_manager_mfa_consumption_requires_current_enrolment(replica, monkeypatch):
    async def scenario(db):
        email = "reviewer@example.invalid"
        fields, setup = server._manager_mfa_setup(email)
        initial = {**ADMIN, **fields, "email": email, "role": "admin", "access_status": "active",
                   "password_version": "first"}
        await db.users.insert_one(initial.copy())
        code = server._totp_code(setup["secret"], int(server.time.time() // 30))
        recovery = setup["recovery_codes"][0]

        async def verify(user, value):
            return await server.verify_manager_mfa(user, value)

        assert not await verify(initial, "１２３４５６")
        await db.users.update_one(ADMIN, {"$set": {"access_status": "disabled"}})
        assert not await verify(initial, code)
        assert not await verify(initial, recovery)
        await db.users.update_one(ADMIN, {"$set": {"access_status": "active", "password_version": "second"}})
        assert not await verify(initial, code)
        assert not await verify(initial, recovery)
        current = await db.users.find_one(ADMIN)
        replacement, updated = server._manager_mfa_setup(email)
        await db.users.update_one(ADMIN, {"$set": replacement})
        assert not await verify(current, code)
        assert not await verify(current, recovery)
        fresh = await db.users.find_one(ADMIN)
        assert fresh["mfa_last_step"] is None
        assert fresh["mfa_recovery_hashes"] == replacement["mfa_recovery_hashes"]

        fresh_code = server._totp_code(updated["secret"], int(server.time.time() // 30))
        for factor in [fresh_code, updated["recovery_codes"][0]]:
            attempts = await asyncio.gather(verify(fresh, factor), verify(fresh, factor))
            assert sum(attempts) == 1
        assert len((await db.users.find_one(ADMIN))["mfa_recovery_hashes"]) == 9

    exercise(replica, monkeypatch, scenario)


def test_community_moderation_pagination_and_concurrent_reactions(replica, monkeypatch):
    async def scenario(db):
        manager = {"id": "m", "full_name": "Manager", "role": "admin", "manager_permissions": ["announcements.manage"]}
        guard = {"id": "g", "role": "employee", "full_name": "Guard"}
        for kind in ("event", "recognition", "announcement"):
            await server.create_community_post(server.CommunityPostIn(body=" Update ", type=kind), manager)
        await db.community_posts.update_many({}, {"$set": {"created_at": "2026-01-01T00:00:00Z"}})
        first = await server.list_community_posts(None, guard, limit=2)
        second = await server.list_community_posts(None, guard, limit=2, before=first["next_cursor"])
        assert second["next_cursor"] is None
        posts = first["posts"] + second["posts"]
        assert len({p["id"] for p in posts}) == 3
        assert all(p["seen_count"] == 2 and p["body"] == "Update" for p in posts)
        post_id = posts[0]["id"]
        toggles = await asyncio.gather(*(server.toggle_like_community_post(post_id, guard) for _ in range(2)))
        assert sorted(p["like_count"] for p in toggles) == [0, 1]
        assert (await db.community_posts.find_one({"id": post_id}))["likes"] == []
        await server.admin_delete_community_post(post_id, manager)
        assert await db.community_posts.count_documents({}) == 2
    exercise(replica, monkeypatch, scenario)


def test_roster_beyond_first_page_and_credential_counts(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 21, 3, 30, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        await db.users.insert_many([
            {"id": f"guard-{n:04}", "email": f"guard-{n}@example.com", "role": "employee", "full_name": "Roster",
             "employee_number": f"R.{n}", "licence_expiry": "2027-02-01", "phone": "private phone",
             "manager_permissions": ["payroll.manage"], "hashed_password": "private", "hourly_rate": 22}
            for n in range(503)
        ])
        await db.users.insert_many([
            {"id": f"manager-{n}", "role": "admin", "email": f"manager-{n}@example.com",
             "full_name": "Roster", "hashed_password": "private"} for n in range(501)
        ])
        managers = (await server.control_list_managers())["managers"]
        assert len(managers) == 501 and all("hashed_password" not in item for item in managers)
        uid = "guard-0502"
        await db.users.update_one({"id": uid}, {"$set": {"licence_expiry": "2026-12-20", "licence_number": "ONT[52]"}})
        await db.users.update_one({"id": "a"}, {"$set": {"licence_expiry": "invalid", "access_status": "disabled"}})
        await db.users.update_one({"id": "b"}, {"$set": {"licence_expiry": "2026-12-19"}})
        await db.sites.insert_many([{"id": f"location-{i}", "name": "City", "assignment_scope": "all"} for i in range(201)])
        await db.sites.insert_one({"id": "other", "name": "Secret", "assignment_scope": "specific",
                                   "manager_ids": ["different-manager"]})
        page = await server.admin_guard_directory(server.GuardDirectoryRequest(query="Roster", page=6, size=100), ADMIN)
        assert page["total"] == 503 and not page["has_more"]
        assert [g["id"] for g in page["guards"]] == ["guard-0500", "guard-0501", uid]
        assert not {"hashed_password", "hourly_rate", "manager_permissions"} & page["guards"][-1].keys()
        assert (await server.admin_guard_directory(server.GuardDirectoryRequest(query=".*"), ADMIN))["total"] == 0
        options = [await server.admin_scheduling_options(ADMIN, n) for n in (1, 2)]
        assert options[0]["has_more"] and not options[1]["has_more"]
        assert {u["id"] for u in options[1]["guards"]} == {"guard-0500", "guard-0501", uid, "b", "c"}
        assert len(options[1]["sites"]) == 2 and all(s["id"] != "other" for p in options for s in p["sites"])
        assert all("licence_number" not in u for p in options for u in p["guards"])
        guard = await db.users.find_one({"id": uid})
        assert (await server.my_compliance({"id": "c"}))["overall_status"] == "unknown"
        assert (await server.my_compliance(guard))["overall_status"] == "expiring_soon"
        await db.wallet_documents.insert_many([
            {"id": str(i), "user_id": uid, "type": "cpr", "expiry": "2027-05-03", "status": "expired"}
            for i in range(51)
        ] + [{"id": "copy", "user_id": uid, "type": "security_licence", "number": "ONT[52]", "expiry": "2026-12-20"},
             {"id": "old", "user_id": uid, "expiry": "2026-12-10", "status": "valid"},
             {"id": "bad", "user_id": uid, "expiry": "2026-02-30"},
             {"id": "other", "user_id": "c", "expiry": "2026-12-10"}])
        wallet = await server.wallet(guard)
        assert wallet["expired_count"] == wallet["expiring_soon_count"] == wallet["unknown_count"] == 1
        assert wallet["overall_status"] == "expired" and wallet["account_licence"] is None
        by_id = {doc["id"]: doc for doc in wallet["documents"]}
        assert len(by_id) == 54 and by_id["old"]["status"] == "expired" and by_id["0"]["status"] == "valid"
        assert by_id["copy"]["days_until_expiry"] == 0 and by_id["bad"]["days_until_expiry"] is None
        compliance = await server.admin_compliance_directory(server.ComplianceRequest(size=2), ADMIN)
        assert compliance["total"] == 506 and compliance["has_more"]
        assert compliance["counts"] == {"expiring": 502, "expired": 1, "expiring_soon": 1, "valid": 0, "unknown": 2}
        assert [g["id"] for g in compliance["guards"]] == ["b", uid]
        filtered = await server.admin_compliance_directory(server.ComplianceRequest(query="ont[52]", status="expiring_soon"), ADMIN)
        assert filtered["total"] == 1 and filtered["counts"]["expired"] == 0
        record = filtered["guards"][0]
        assert record["total_docs"] == 54 and record["expired_docs"] == record["expiring_soon_docs"] == 1
        assert record["days_until_expiry"] == 0 and "phone" not in record and "hashed_password" not in record

    exercise(replica, monkeypatch, scenario)


def test_access_grid_uses_one_transaction_for_permissions_revocations_and_audit(replica, monkeypatch):
    async def scenario(db):
        ids = sorted(str(uuid.uuid4()) for _ in range(2))
        await db.users.insert_many([
            {"id": uid, "full_name": "Manager", "role": "admin", "email": uid + "@example.com",
             "access_revision": i, "access_status": "active", "manager_permissions": ["dashboard.view"]}
            for i, uid in enumerate(ids)
        ])
        await db.manager_sessions.insert_one({"id": "session", "user_id": ids[0]})
        actor = {"id": "director", "name": "Reviewer"}
        changes = [{"manager_id": uid, "status": "active" if i else "disabled",
                    "expected_revision": 0, "permissions": [] if not i else ["payroll.manage"]}
                   for i, uid in enumerate(ids)]

        for invalid, status in [([changes[0]] * 2, 422), ([{**changes[0], "permissions": ["unknown"]}], 422), (changes, 409)]:
            with pytest.raises(HTTPException) as exc:
                await server.control_access_grid(server.GridRequest(changes=invalid), actor)
            assert exc.value.status_code == status
            assert await db.manager_sessions.count_documents({"user_id": ids[0]}) == 1
            assert await db.access_audit.count_documents({}) == 0
            assert (await db.users.find_one({"id": ids[0]}))["access_status"] == "active"

        changes[1]["expected_revision"] = 1
        result = await server.control_access_grid(server.GridRequest(changes=changes), actor)
        first, second = result["managers"]
        assert (first["status"], first["permissions"], first["access_revision"]) == ("disabled", [], 1)
        assert (second["status"], second["permissions"], second["access_revision"]) == ("active", ["payroll.manage"], 2)
        assert await db.manager_sessions.count_documents({"user_id": ids[0]}) == 0
        assert await db.access_audit.count_documents({"actor.id": "director", "action": "manager.access_updated"}) == 2
        with pytest.raises(HTTPException) as exc:
            await server.control_access_grid(server.GridRequest(changes=changes), actor)
        assert exc.value.status_code == 409
        assert await db.access_audit.count_documents({}) == 2
    exercise(replica, monkeypatch, scenario)


def test_guard_overnight_schedule_across_week_and_dst_boundary(replica, monkeypatch):
    async def scenario(db):
        # Toronto's Sunday is 23 hours long. Both midnight endpoints are exclusive
        # for adjacent shifts, including those assigned to a different guard.
        now = datetime(2027, 3, 14, 7, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        start, end = "2027-03-14T00:00:00-05:00", "2027-03-15T00:00:00-04:00"
        night = await assign("a", "2027-03-13T23:00:00-05:00", "2027-03-14T05:00:00-04:00")
        day = await assign("a", "2027-03-14T07:00:00-04:00", "2027-03-14T09:00:00-04:00")
        await assign("b", "2027-03-13T23:00:00-05:00", "2027-03-14T05:00:00-04:00")
        guard = {"id": "a"}
        bounds = {"start": start, "end": end}
        rows = (await server.schedule(guard, **bounds, overlap=True))["shifts"]
        assert [s["id"] for s in rows] == [night["id"], day["id"]]
        assert rows[0]["site"]["name"] == "Site"
        assert [s["id"] for s in (await server.schedule(guard, **bounds))["shifts"]] == [day["id"]]
        page = await server.schedule(guard, **bounds, overlap=True, after=night["id"])
        assert [s["id"] for s in page["shifts"]] == [day["id"]]
        stats = await server.schedule_stats(guard, "America/Toronto", sunday=True)
        assert stats["week_hours"] == 2 and stats["week_earnings"] == 50

        await assign("c", "2027-03-13T22:00:00-05:00", start)
        await assign("c", end, "2027-03-15T03:00:00-04:00")
        assert not (await server.schedule({"id": "c"}, **bounds, overlap=True))["shifts"]

    exercise(replica, monkeypatch, scenario)


def test_schedule_directory_scope_duration_and_calendar_across_pages(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        await db.projects.insert_one({"id": "private", "name": "Private", "assignment_scope": "selected",
                                      "manager_ids": ["other"]})
        await db.users.update_one({"id": "b"}, {"$set": {"full_name": "Worker [2]"}})
        base = {"site_id": "site", "start": now.isoformat(), "end": (now + timedelta(hours=1)).isoformat(),
                "status": "scheduled", "pay_rate": 18}
        await db.shifts.insert_many([
            {**base, "id": f"s{i:03}", "user_id": "a"} for i in range(500)
        ] + [{**base, "id": "a", "user_id": "b", "end": (now + timedelta(minutes=90)).isoformat()},
             {**base, "id": "private", "user_id": "b", "project_id": "private"}])
        page = server.ShiftDirectoryRequest
        results = await server.admin_shift_directory(page(page=6, size=100), ADMIN)
        assert results["total"] == 501 and results["max_hours"] == 1.5
        assert [row["id"] for row in results["shifts"]] == ["a"]
        assert results["shifts"][0]["user"]["full_name"] == "Worker [2]"
        for query in ("[2]", "wORker", "site"):
            results = await server.admin_shift_directory(page(query=query, duration=(1.5, 1.5)), ADMIN)
            assert results["total"] == 1 and results["shifts"][0]["id"] == "a"
        results = await server.admin_shift_directory(page(query="Private"), ADMIN)
        assert results["total"] == 0 and results["max_hours"] == 0
        results = await server.admin_shift_directory(page(duration=(0, 1)), ADMIN)
        assert results["total"] == 500 and results["max_hours"] == 1.5
        with pytest.raises(HTTPException) as invalid:
            await server.admin_shift_directory(page(duration=(4, 1)), ADMIN)
        assert invalid.value.status_code == 422
        assert (await server.admin_list_shifts(ADMIN, shift_status=None, page=2))["shifts"][0]["id"] == "a"
        assert server.required_manager_permission("/api/admin/shifts/directory") == "scheduling.manage"
        guard = {"id": "a"}
        stats = await server.schedule_stats(guard)
        assert stats["week_hours"] == 500 and stats["week_earnings"] == 9000
        cursor, seen = None, []
        for length in [200, 200, 100]:
            records = await server.schedule(guard, after=cursor)
            assert len(records["shifts"]) == length
            seen.extend(item["id"] for item in records["shifts"])
            cursor = records["next_cursor"]
        assert cursor is None and seen == [f"s{i:03}" for i in range(500)]
        with pytest.raises(HTTPException) as hidden:
            await server.schedule(guard, after="private")
        assert hidden.value.status_code == 409

    exercise(replica, monkeypatch, scenario)


def test_marketplace_pages_ignore_closed_locations_and_keep_claims_private(replica, monkeypatch):
    async def scenario(db):
        now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
        monkeypatch.setattr(server, "now_utc", lambda: now)
        await db.sites.insert_many([{"id": f"site{i}", "name": "Site"} for i in range(500)] + [
            {"id": "inactive", "name": "Closed", "active": False},
            {"id": "private", "name": "Restricted", "assignment_scope": "selected", "manager_ids": ["other"]},
        ])
        assert len((await server.admin_announcement_sites(ADMIN, 3))["sites"]) == 101
        assert len((await server.admin_list_sites(ADMIN, 2))["sites"]) == 2
        base = {"site_id": "site", "start": now.isoformat(), "end": (now + timedelta(hours=1)).isoformat(),
                "claimed_by": ["b"], "waitlist": ["a", "c"], "posted_by": ADMIN["id"]}
        await db.open_shifts.insert_many([{**base, "id": f"s{i:03}"} for i in range(201)] + [
            {**base, "id": "s099-hidden", "site_id": "inactive"},
            {**base, "id": "later", "site_id": "private", "start": (now + timedelta(days=8)).isoformat(),
             "end": (now + timedelta(days=9)).isoformat()},
            {**base, "id": "old", "start": (now - timedelta(hours=1)).isoformat(), "end": now.isoformat()},
        ])
        assert server.required_manager_permission("/api/admin/open-shifts/directory") == "scheduling.manage"
        records = await server.admin_open_shift_directory(server.ShiftDirectoryRequest(
            page=3, size=100, period="current"), ADMIN)
        assert records["total"] == 201 and records["shifts"][0]["id"] == "s200"
        past = await server.admin_open_shift_directory(server.ShiftDirectoryRequest(period="past"), ADMIN)
        assert past["total"] == 1 and past["shifts"][0]["id"] == "old"
        cursor, seen = None, []
        for length in [100, 100, 1]:
            records = await server.list_open_shifts({"id": "a"}, after=cursor,
                                                    to_date=(now + timedelta(days=7)).isoformat())
            assert len(records["shifts"]) == length
            for item in records["shifts"]:
                assert item["on_waitlist"] and item["claimed_count"] == 1
                assert not {"posted_by", "claimed_by", "waitlist"}.intersection(item)
                seen.append(item["id"])
            cursor = records["next_cursor"]
        assert seen == [f"s{i:03}" for i in range(201)] and cursor is None
        with pytest.raises(HTTPException) as stale:
            await server.list_open_shifts({"id": "a"}, after="s099-hidden")
        assert stale.value.status_code == 409

    exercise(replica, monkeypatch, scenario)


def test_swap_privacy_replacement_and_decisions(replica, monkeypatch):
    async def scenario(db):
        users = [{"id": uid, "full_name": uid.upper(), "role": "employee"} for uid in "abc"]
        owner, first, second = users
        shift = await assign("a")
        with pytest.raises(HTTPException) as denied:
            await server.swap_guard({"id": "manager", "role": "admin"})
        assert denied.value.status_code == 403
        with pytest.raises(HTTPException) as stale:
            await server.request_swap(shift["id"], server.SwapRequestIn(expected_revision=9), owner)
        assert stale.value.status_code == 409
        request = server.SwapRequestIn(reason="Private appointment", expected_revision=0)
        swap = await server.request_swap(shift["id"], request, owner)
        swap_id = swap["id"]
        assert not (await server.list_shift_swaps(owner, view="market"))["total"]
        market, = (await server.list_shift_swaps(first))["marketplace"]
        assert set(market) <= set(server._SWAP_FIELDS)
        assert not {"requester_name", "requester_id", "reason", "shift_id", "site_id", "manager_note"} & set(market)
        submitted, = (await server.list_shift_swaps(owner))["own"]
        assert submitted["reason"] == request.reason
        blocking = await assign("b")
        with pytest.raises(HTTPException) as conflict:
            await server.volunteer_swap(swap_id, first)
        assert conflict.value.status_code == 409
        await server.admin_delete_shift(blocking["id"], 0, ADMIN)
        await server.volunteer_swap(swap_id, first)
        offer, = (await server.list_shift_swaps(first, view="offers"))["swaps"]
        assert offer["status"] == "accepted" and "reason" not in offer
        assert not (await server.list_shift_swaps(second, view="offers"))["swaps"]
        admin_row, = (await server.admin_list_swaps(ADMIN, "accepted"))["swaps"]
        assert admin_row["offer_id"] == offer["offer_id"] and admin_row["reason"] == request.reason
        receipt = server.SwapOfferIn(offer_id=offer["offer_id"])
        with pytest.raises(HTTPException) as wrong:
            await server.withdraw_swap(swap_id, receipt, second)
        assert wrong.value.status_code == 409
        await server.withdraw_swap(swap_id, receipt, first)
        again, = (await server.list_shift_swaps(second, view="market"))["swaps"]
        assert again == market
        await server.volunteer_swap(swap_id, second)
        for action in ("approve", "reject"):
            for proof in (None, receipt.offer_id):
                with pytest.raises(HTTPException) as outdated:
                    await server.admin_swap_decision(swap_id, server.SwapActionIn(action=action, offer_id=proof), ADMIN)
                assert outdated.value.status_code == 409
        assert await db.shifts.find_one({"id": shift["id"], "user_id": "a"})
        new, = (await server.admin_list_swaps(ADMIN, "accepted"))["swaps"]
        assert new["volunteer_id"] == "c" and new["offer_id"] != receipt.offer_id
        approved = server.SwapActionIn(action="approve", offer_id=new["offer_id"], reason="Coverage confirmed")
        await server.admin_swap_decision(swap_id, approved, ADMIN)
        assert await db.shifts.find_one({"id": shift["id"], "user_id": "c"})
        assigned = await server.get_shift(shift["id"], second)
        assert assigned["user_id"] == second["id"] and not assigned["swap_pending"]
        assert not {"swapped_from", "last_swap_requested_at"} & set(assigned)
        assert not (await server.list_shift_swaps(first, view="offers"))["total"]
        decision, = (await server.list_shift_swaps(second, view="offers"))["swaps"]
        assert decision["shared_note"] == approved.reason and decision["status"] == "approved"
        assert not {"reason", "manager_note", "requester_id", "approved_by"} & set(decision)
        with pytest.raises(HTTPException):
            await server.withdraw_swap(swap_id, server.SwapOfferIn(offer_id=new["offer_id"]), second)
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_swap_pages_and_expiry_with_ties(replica, monkeypatch):
    async def scenario(db):
        guard = {"id": "a", "full_name": "A"}
        now = scheduling.claim_time()
        base = {"requester_id": "b", "site_id": "site", "status": "open", "created_at": now.isoformat(),
                "start": START, "end": END, "reason": "Not public", "manager_note": "Legacy note"}
        await db.shift_swaps.insert_many([
            {**base, "id": f"swap{i:03}", "shift_id": str(i)} for i in range(103)
        ] + [{**base, "id": "old", "shift_id": "old", "end": now.isoformat()},
             {**base, "id": "stale", "shift_id": "stale", "status": "accepted", "volunteer_id": "a",
              "end": (now - timedelta(hours=1)).isoformat()}])
        results = [await server.list_shift_swaps(guard, view="market", page=i) for i in (1, 2, 3)]
        assert all(result["total"] == 103 for result in results)
        assert [row["id"] for result in results for row in result["swaps"]] == [f"swap{i:03}" for i in range(103)]
        assert (await server.admin_list_swaps(ADMIN, "open", page=2))["swaps"][0]["id"] == "swap002"
        assert (await server.admin_list_swaps(ADMIN, "expired"))["total"] == 2
        assert (await server.admin_list_swaps(ADMIN, "accepted"))["total"] == 0
        assert (await server.list_shift_swaps({"id": "b"}, view="mine", page=3))["total"] == 105
        offer, = (await server.list_shift_swaps(guard, view="offers"))["swaps"]
        assert offer["status"] == "expired" and "manager_note" not in offer and "reason" not in offer
        await db.shift_swaps.insert_one({**base, "id": "recent", "shift_id": "recent", "status": "accepted",
                                        "created_at": (now - timedelta(days=1)).isoformat(), "volunteer_id": "a",
                                        "volunteered_at": now.isoformat()})
        latest, = (await server.list_shift_swaps(guard, view="offers", size=1))["swaps"]
        assert latest["id"] == "recent"
        with pytest.raises(HTTPException) as ended:
            await server.volunteer_swap("old", guard)
        assert ended.value.status_code == 409
        with pytest.raises(HTTPException) as ended:
            await server.admin_swap_decision("stale", server.SwapActionIn(action="approve"), ADMIN)
        assert ended.value.status_code == 409
    exercise(replica, monkeypatch, scenario)


def test_swap_concurrency_receipts_and_rollback(replica, monkeypatch):
    async def scenario(db):
        owner, first, second = [{"id": uid, "full_name": uid.upper()} for uid in "abc"]
        shift = await assign("a")
        request = await server.request_swap(shift["id"], server.SwapRequestIn(), owner)
        sid = request["id"]
        with monkeypatch.context() as failing:
            failing.setattr(server.notif, "save_inapp", AsyncMock(side_effect=RuntimeError("storage unavailable")))
            with pytest.raises(RuntimeError):
                await server.volunteer_swap(sid, first)
        assert await db.shift_swaps.find_one({"id": sid, "status": "open"})
        results = await asyncio.gather(*(server.volunteer_swap(sid, person) for person in (first, second)),
                                       return_exceptions=True)
        assert sum(isinstance(result, HTTPException) for result in results) == 1
        pending, = (await server.admin_list_swaps(ADMIN, "accepted"))["swaps"]
        volunteer = pending["volunteer_id"]
        assert await db.notifications.find_one({"user_id": "a", "category": "swap", "link": "/shift-swaps/mine"})
        await server.cancel_swap(sid, owner)
        assert await db.notifications.find_one({"user_id": volunteer, "link": "/shift-swaps/offers",
                                                "title": "Swap cancelled"})
        sid = (await server.request_swap(shift["id"], server.SwapRequestIn(), owner))["id"]
        await server.volunteer_swap(sid, first)
        await server.admin_swap_decision(sid, server.SwapActionIn(action="reject", reason="Retain shift"), ADMIN)
        assert await db.notifications.find_one({"user_id": "b", "link": "/shift-swaps/offers",
                                                "title": "Shift swap declined"})
        sid = (await server.request_swap(shift["id"], server.SwapRequestIn(), owner))["id"]
        await server.volunteer_swap(sid, second)
        await server.admin_delete_shift(shift["id"], 0, ADMIN)
        assert await db.notifications.find_one({"user_id": "c", "link": "/shift-swaps/offers",
                                                "body": {"$regex": "assignment changed"}})
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def payroll_draft(**overrides):
    return server.PayrollCalculateIn(**{
        "user_id": "a", "period_start": "2024-12-01", "period_end": "2024-12-15", "pay_date": "2024-12-16",
        "time_zone": "America/Toronto", "hourly_rate": 25, "overtime_threshold": 8, "overtime_multiplier": 1.5,
        "tax_rate": 0.1, **overrides,
    })


def payroll_clock():
    return {"id": "clock", "shift_id": "duty", "site_id": "site", "user_id": "a", "revision": 0,
            "clock_in": "2024-12-10T13:00:00+00:00", "clock_out": "2024-12-10T21:00:00+00:00",
            "hours_worked": 8}


def test_payroll_overlapping_windows_claim_once_and_cancel_releases_time(replica, monkeypatch):
    async def scenario(db):
        await db.timeclock.insert_one(payroll_clock())
        values = [payroll_draft(), payroll_draft(period_start="2024-12-10")]
        results = await asyncio.gather(*(server.calculate_payroll(v, ADMIN) for v in values), return_exceptions=True)
        winner, = (result for result in results if isinstance(result, dict))
        other, = (result for result in results if isinstance(result, HTTPException))
        assert other.status_code == 409 and "overlapping" in other.detail
        assert await db.payroll.count_documents({}) == 1 and "clock_entry_ids" not in winner
        await server.admin_update_payroll(winner["id"], server.AdminUpdatePayrollIn(expected_revision=0, status="cancelled"), ADMIN)
        replacement = await server.calculate_payroll(values[0], ADMIN)
        assert replacement["hours_regular"] == 8
        await db.payroll.update_one({"id": replacement["id"]}, {"$unset": {"clock_entry_ids": ""}})
        with pytest.raises(HTTPException, match="overlapping"):
            await server.calculate_payroll(values[1], ADMIN)
        await server.admin_delete_payroll(replacement["id"], 0, ADMIN)
        assert (await server.calculate_payroll(values[1], ADMIN))["net"] == 180
    exercise(replica, monkeypatch, scenario)


def test_payroll_refresh_rechecks_source_at_approval_and_release(replica, monkeypatch):
    async def scenario(db):
        objects = {}
        async def put(key, data, _content_type):
            objects[key] = data
        async def delete(key):
            objects.pop(key, None)
        monkeypatch.setattr(server.storage, "put", put)
        monkeypatch.setattr(server.storage, "delete", delete)
        await db.timeclock.insert_one(payroll_clock())
        draft = await server.calculate_payroll(payroll_draft(), ADMIN)
        key = draft["id"]

        async def update(revision, **changes):
            return await server.admin_update_payroll(key, server.AdminUpdatePayrollIn(
                expected_revision=revision, **changes), ADMIN)

        async def refresh(revision):
            return await server.refresh_payroll_hours(key, server.RefreshPayrollIn(expected_revision=revision), ADMIN)

        for status in ("under_review", "approved"):
            with pytest.raises(HTTPException, match="add up"):
                await update(0, status=status, hours_regular=7)
        await update(0, status="under_review", notes="private", deductions=[{"label": "Item", "amount": 1}])
        await server.admin_update_timeclock("clock", server.AdminUpdateTimeclockIn(
            expected_revision=0, notes="Correction", hours_worked=7.75), ADMIN)
        with pytest.raises(HTTPException, match="Timeclock hours changed"):
            await update(1, status="approved")
        latest = await refresh(1)
        assert latest["hours_regular"] == 7.75 and latest["net"] == 173.37
        assert latest["history"][-1]["previous"]["gross"] == 200 and latest["revision"] == 2
        with pytest.raises(HTTPException, match="Payroll changed"):
            await refresh(1)
        await update(2, status="approved")
        with pytest.raises(HTTPException, match="drafts"):
            await refresh(3)
        await db.timeclock.insert_one({**payroll_clock(), "id": "extra", "shift_id": None,
                                       "clock_in": "2024-12-11T09:00:00-05:00", "hours_worked": 1})
        with pytest.raises(HTTPException, match="Timeclock hours changed"):
            await update(3, status="released")
        assert not objects and not await db.stored_files.count_documents({})
        assert not await db.notifications.count_documents({"category": "payroll"})
        await update(3, status="under_review")
        result = await refresh(4)
        assert result["hours_overtime"] == 0.75 and result["gross"] == 228.13
        await update(5, status="approved")
        released = await update(6, status="released")
        assert released["company_name"] == server.COMPANY["name"] and len(objects) == 1
        assert await db.notifications.find_one({"user_id": "a", "link": "/payroll/" + key})
        guard = {"id": "a", "role": "employee"}
        info = await server.payroll_stub(key, guard)
        assert info["net"] == released["net"] and info["company_name"] == released["company_name"]
        assert all(set(item) == {"hours", "date"} for item in info["line_items"])
        assert not {"clock_entry_ids", "notes", "history", "comments", "created_by"} & set(info)
        with pytest.raises(HTTPException) as denied:
            await server.payroll_stub(key, {"id": "b", "role": "employee"})
        assert denied.value.status_code == 404
    exercise(replica, monkeypatch, scenario, real_inbox=True)


def test_payroll_history_scopes_cursors_and_keeps_summary_across_pages(replica, monkeypatch):
    async def scenario(db):
        base = {"user_id": "a", "status": "paid", "period_end": "2024-01-01", "gross": 13.45,
                "hours_regular": 1.25, "hours_overtime": 0.50, "notes": "private"}
        await db.payroll.insert_many([dict(base, id=f"row{i:03}") for i in range(101)] + [
            dict(base, id="private", user_id="b"), dict(base, id="cancel", status="cancelled")])
        first = await server.payroll({"id": "a"}, limit=50)
        second = await server.payroll({"id": "a"}, limit=50, before=first["next_cursor"])
        last = await server.payroll({"id": "a"}, limit=50, before=second["next_cursor"])
        assert last["next_cursor"] is None and last["current"]["id"] == "row100"
        rows = first["periods"] + second["periods"] + last["periods"]
        assert [item["id"] for item in rows] == [f"row{i:03}" for i in reversed(range(101))]
        assert all("notes" not in item for item in rows)
        assert last["total_hours"] == 176.75 and last["total_gross"] == 1358.45
        for cursor in ("private", "cancel"):
            with pytest.raises(HTTPException) as denied:
                await server.payroll({"id": "a"}, before=cursor)
            assert denied.value.status_code == 404
    exercise(replica, monkeypatch, scenario)


def test_payroll_concurrent_cross_source_approvals_need_current_review(replica, monkeypatch):
    async def scenario(db):
        await db.timeclock.insert_one(payroll_clock())
        clock = await server.calculate_payroll(payroll_draft(), ADMIN)
        manual = await server.admin_create_payroll(server.AdminCreatePayrollIn(
            user_id="a", period_start="2024-12-10", period_end="2024-12-20",
            hours_regular=3, pay_rate=23,
        ), ADMIN)

        async def approve(key, review=None):
            return await server.admin_update_payroll(key, server.AdminUpdatePayrollIn(
                expected_revision=0, status="approved", overlap_review=review), ADMIN)

        outcomes = await asyncio.gather(approve(manual["id"]), approve(clock["id"]), return_exceptions=True)
        assert sorted(item.status_code if isinstance(item, HTTPException) else 200 for item in outcomes) == [200, 409]
        first = await db.payroll.find_one({"status": "approved"})
        second = await db.payroll.find_one({"status": "submitted"})
        assert first["overlap_checked"] and first["revision"] == 1
        assert "overlap_review" not in first["history"][-1] and second["revision"] == 0
        previous = {"id": first["id"], "revision": 1}
        reason = "Separate training shift after gate duty"
        for periods, note in [([previous, previous], reason), ([previous], " "),
                              ([dict(previous, id="other")], reason), ([dict(previous, revision=0)], reason)]:
            with pytest.raises(HTTPException) as blocked:
                await approve(second["id"], {"periods": periods, "reason": note})
            assert blocked.value.status_code == 409
        await server.admin_update_payroll(first["id"], server.AdminUpdatePayrollIn(
            expected_revision=1, comments=[{"text": "Reviewed"}]), ADMIN)
        with pytest.raises(HTTPException, match="changed"):
            await approve(second["id"], {"periods": [previous], "reason": reason})
        saved = await approve(second["id"], {"periods": [dict(previous, revision=2)], "reason": reason})
        event = saved["history"][-1]
        review = event["overlap_review"]
        assert event["by"] == ADMIN["id"] and review["reason"] == reason
        matched = review["periods"][0]
        assert matched["id"] == first["id"] and matched["revision"] == 2 and matched["gross"] == first["gross"]
        assert matched["source"] == ("Manual" if first["id"] == manual["id"] else "Timeclock")
        private = await server.payroll_stub(saved["id"], {"id": "a", "role": "employee"})
        assert "history" not in private and reason not in str(private) and "overlap_checked" not in private
        await server.admin_update_payroll(saved["id"], server.AdminUpdatePayrollIn(
            expected_revision=1, status="under_review"), ADMIN)
        with pytest.raises(HTTPException, match="need review"):
            await server.admin_update_payroll(saved["id"], server.AdminUpdatePayrollIn(
                expected_revision=2, status="approved"), ADMIN)
    exercise(replica, monkeypatch, scenario)


def test_payroll_import_dates_and_prior_releases(replica, monkeypatch):
    async def scenario(db):
        await db.users.update_one({"id": "a"}, {"$set": {"licence_number": "00123456"}})
        await db.timeclock.insert_one(payroll_clock())
        clock = await server.calculate_payroll(payroll_draft(), ADMIN)
        prior = dict(user_id="a", status="paid", imported=True, hours_regular=2, gross=40, revision=1,
                     period_start="2024-12-05", period_end="2024-12-14", shift_dates=["2024-12-09"])
        await db.payroll.insert_many([
            dict(prior, id="unrelated"),
            dict(prior, id="cancelled", status="cancelled", shift_dates=["2024-12-10"]),
            dict(prior, id="different", user_id="b", shift_dates=["2024-12-10"]),
        ])
        async def approve(key, **values):
            return await server.admin_update_payroll(key, server.AdminUpdatePayrollIn(
                expected_revision=0, status="approved", **values), ADMIN)
        assert (await approve(clock["id"]))["status"] == "approved"
        await db.payroll.insert_one(dict(prior, id="import", status="submitted", revision=0,
            pay_rate=20, lic_number="00123456", period_start="2024-12-09", period_end="2024-12-17",
            shift_dates=["2024-12-10", "2024-12-12"]))
        with pytest.raises(HTTPException, match="imported shift"):
            await approve("import", period_start="2024-12-11")
        with pytest.raises(HTTPException, match="need review"):
            await approve("import")
        saved = await approve("import", overlap_review={"periods": [{"id": clock["id"], "revision": 1}],
                                                       "reason": "Separate assignment"})
        assert saved["overlap_checked"]
        # A previously approved row predating overlap checks must be reviewed
        # on release. A failed review cannot publish an alert or a document.
        await db.payroll.update_one({"id": clock["id"]}, {"$unset": {"overlap_checked": ""}})
        monkeypatch.setattr(server, "_generate_pay_stub_pdf", AsyncMock(return_value="/api/files/paystubs/old.pdf"))
        remove = AsyncMock()
        monkeypatch.setattr(server, "_delete_stored_file", remove)
        with pytest.raises(HTTPException, match="need review"):
            await server.admin_update_payroll(clock["id"], server.AdminUpdatePayrollIn(
                expected_revision=1, status="released"), ADMIN)
        remove.assert_awaited_once()
        assert not await db.notifications.count_documents({"category": "payroll"})
    exercise(replica, monkeypatch, scenario)


def test_director_calendar_shares_manager_guard_transactions(replica, monkeypatch):
    async def scenario(db):
        actor = {"id": "director", "name": "Operator"}
        uid = uuid.uuid4()
        target = dict(id=uid, actor_role="director")
        fields = dict(site_id="site", user_id="a", start="2031-03-08T23:00:00-05:00",
                      end="2031-03-09T06:00:00-04:00", role="Patrol", pay_rate=20)
        window = server.CalendarWindow(first="2031-03-09", days=1, actor_role="director")

        async def submit(action, **changes):
            return await server.control_shift_change(server.CalendarAssignment(
                **target, action=action, shift={**fields, **changes}, expected_revision=0), actor)

        await submit("assign")
        result = await server.control_calendar(window, actor)
        assert {g["name"] for g in result["guards"]} == set("abc")
        assert not any("email" in g for g in result["guards"])
        assert len(result["shifts"]) == 1 and result["shifts"][0]["id"] == str(uid)
        with pytest.raises(HTTPException, match="conflict"):
            await assign("a", fields["start"], fields["end"])
        with pytest.raises(HTTPException, match="assignment"):
            await submit("edit", site_id=None, project_id="missing")
        await db.projects.insert_one({"id": "p", "status": "planned",
                                      "start_date": "2031-03-09", "end_date": "2031-03-10"})
        with pytest.raises(HTTPException, match="within"):
            await submit("edit", site_id=None, project_id="p")
        await submit("edit", user_id="b")
        with pytest.raises(HTTPException, match="changed"):
            await submit("edit", user_id="c")
        cancel = server.CalendarCancel(**target, expected_revision=1, action="cancel")
        await server.control_shift_change(cancel, actor)
        assert (await db.shifts.find_one({"id": str(uid)}))["status"] == "cancelled"
        assert await db.access_audit.count_documents({"shift_id": str(uid)}) == 3
        assigned = await assign("a", fields["start"], fields["end"])
        await db.timeclock.insert_one({"id": str(uuid.uuid4()), "shift_id": assigned["id"]})
        assert any(s["protected"] and s["id"] == assigned["id"]
                   for s in (await server.control_calendar(window, actor))["shifts"])
        with pytest.raises(HTTPException, match="time record"):
            await server.control_shift_change(server.CalendarCancel(
                actor_role="director", id=assigned["id"], expected_revision=0, action="cancel"), actor)

        target["id"] = uuid.uuid4()
        fields.pop("user_id")
        post = server.CalendarOpening(**target, action="post", shift={**fields, "spots_available": 2})
        await server.control_shift_change(post, actor)
        with pytest.raises(HTTPException, match="submitted"):
            await server.control_shift_change(post, actor)
        await db.open_shifts.update_one({"id": str(target["id"])}, {"$push": {"claimed_by": "b"}})
        opening = next(r for r in (await server.control_calendar(window, actor))["shifts"] if r["status"] == "open")
        assert opening["remaining"] == 1 and opening["protected"] and "claimed_by" not in opening
        withdraw = server.CalendarWithdraw(**target, action="withdraw")
        with pytest.raises(HTTPException, match="claims"):
            await server.control_shift_change(withdraw, actor)
        await db.open_shifts.update_one({"id": str(target["id"])}, {"$set": {"claimed_by": []}})
        await server.control_shift_change(withdraw, actor)
        assert await db.open_shifts.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


@pytest.mark.parametrize("kind", ["site", "project"])
def test_location_access_serializes_directors_and_audits_only_winner(replica, monkeypatch, kind):
    async def scenario(db):
        admins = ["north", "south", "west"]
        await db.users.insert_many([{"id": uid, "role": "admin", "access_status": "active",
                                     "email": uid + "@example.com"} for uid in admins])
        if kind == "project":
            await db.projects.insert_one({"id": kind, "name": "Event", "site_id": "site", "status": "active"})
        collection = db.sites if kind == "site" else db.projects
        update = getattr(server, f"control_update_{kind}_assignment")
        original = await collection.find_one({"id": kind}, {"_id": 0})

        async def change(uid, version=0):
            body = server.ControlAssignmentUpdateIn(expected_revision=version, assignment_scope="selected",
                                                    manager_ids=[uid, uid])
            return await update(kind, body, {"id": "director-" + uid})

        results = await asyncio.gather(change("north"), change("south"), return_exceptions=True)
        failures = [v for v in results if isinstance(v, HTTPException)]
        assert len(failures) == 1 and failures[0].status_code == 409
        winner, = [v for v in results if isinstance(v, dict)]
        assigned, = winner["manager_ids"]
        assert winner["assignment_revision"] == 1
        assert await collection.find_one({"id": kind}, {"_id": 0}) == winner
        audit, = await db.access_audit.find().to_list(None)
        assert audit["action"] == f"{kind}.assignment_updated"
        assert audit["before"] == original and audit["after"] == winner
        assert audit["actor"]["id"] == "director-" + assigned
        assert audit["site_id"] == "site"
        if kind == "project":
            assert audit["project_id"] == kind
        for uid in admins:
            row = await db.users.find_one({"id": uid})
            assert row.get("work_locations_revision", 0) == int(uid != assigned)
        await change("west", 1)
        assert (await db.users.find_one({"id": "west"}))["work_locations_revision"] == 2
        assert (await db.users.find_one({"id": assigned}))["work_locations_revision"] == 1
        assert not await db.users.count_documents({"role": "employee", "work_locations_revision": {"$exists": True}})
        assert await db.access_audit.count_documents({}) == 2

    exercise(replica, monkeypatch, scenario)


def test_location_access_rollback_and_status_change(replica, monkeypatch):
    async def scenario(db):
        await db.users.insert_one({"id": "manager", "role": "admin", "access_status": "active",
                                   "email": "manager@example.com"})
        actor = {"id": "director"}
        create = server.ControlProjectCreateIn(
            site_id="site", name="Concert", assignment_type="one_time", status="planned",
            start_date="2031-06-01", end_date="2031-06-01", address="100 Test Road",
            place_id="test-project", latitude=43.7, longitude=-79.4, assignment_scope="all",
        )
        project = await server.control_create_project(create, actor)
        assert project["assignment_revision"] == 0
        assert (await db.users.find_one({"id": "manager"}))["work_locations_revision"] == 1
        close = server.ControlAssignmentUpdateIn(expected_revision=0, assignment_scope="all",
                                                 status="completed", active=False)
        with monkeypatch.context() as patch:
            patch.setattr(type(db.access_audit), "insert_one", AsyncMock(side_effect=RuntimeError("audit offline")))
            with pytest.raises(RuntimeError, match="audit offline"):
                await server.control_update_project_assignment(project["id"], close, actor)
        assert await db.projects.find_one({"id": project["id"]}, {"_id": 0}) == project
        assert (await db.users.find_one({"id": "manager"}))["work_locations_revision"] == 1
        saved = await server.control_update_project_assignment(project["id"], close, actor)
        assert saved["status"] == "completed" and saved["active"] is False
        assert (await db.users.find_one({"id": "manager"}))["work_locations_revision"] == 2
        assert await db.access_audit.count_documents({}) == 2

    exercise(replica, monkeypatch, scenario)
