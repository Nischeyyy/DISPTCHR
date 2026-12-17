"""Integration tests using a new loopback replica set and independent database clients."""
import asyncio
import os
import shutil
import socket
import subprocess
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient

import server
from scheduling import ScheduleStore

pytestmark = pytest.mark.skipif(os.getenv("DISPTCHR_SCHEDULE_TESTS") != "1",
                                reason="Requires a local mongod executable")
ADMIN = {"id": "manager"}
START, END = "2026-12-10T08:00:00-05:00", "2026-12-10T16:00:00-05:00"


@pytest.fixture(scope="module")
def replica(tmp_path_factory):
    binary = shutil.which("mongod") or next(
        (Path(__file__).resolve().parents[2] / ".local/mongodb-binaries").glob("mongod-*"), None)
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


def exercise(replica, monkeypatch, scenario):
    async def run():
        client = AsyncIOMotorClient(replica, replicaSet="schedule")
        db = client["disptchr_schedule_" + uuid.uuid4().hex]
        try:
            schedules = ScheduleStore(db)
            await schedules.configure(production=True)
            monkeypatch.setattr(server, "db", db)
            monkeypatch.setattr(server, "schedules", schedules)
            monkeypatch.setattr(server, "send_push", AsyncMock())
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
        server.AdminCreateShiftIn(user_id=uid, start=start, end=end, site_id="site"), manager)


async def open_shift():
    return await server.admin_create_open_shift(
        server.AdminCreateOpenShiftIn(start=START, end=END, site_id="site"), ADMIN)


def test_concurrent_managers_and_guard_claim(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        tasks = [assign("a", manager={"id": str(i)}) for i in range(8)]
        tasks.append(server.claim_shift(source["id"], {"id": "a"}))
        results = await asyncio.gather(*tasks, return_exceptions=True)
        assert sum(isinstance(result, dict) for result in results) == 1
        assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 8
        assert server.notif.save_inapp.await_count == 1
        assert await db.shifts.count_documents({}) == 1
        scheduled = await db.shifts.find_one({})
        source = await db.open_shifts.find_one({})
        assert source["claimed_by"] == (["a"] if scheduled.get("claimed_from_open") else [])
        assert scheduled["start"] == "2026-12-10T13:00:00+00:00"
        await assign("a", "2026-12-10T21:00:00Z", "2026-12-10T22:00:00Z")
        assert await db.shifts.count_documents({}) == 2
    exercise(replica, monkeypatch, scenario)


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
        claimed = await server.claim_shift(source["id"], {"id": "a"})
        shift_id = claimed["shift_id"]
        await server.claim_shift(source["id"], {"id": "b"})
        swap = await server.request_swap(shift_id, server.SwapRequestIn(), {"id": "a", "full_name": "A"})
        await server.volunteer_swap(swap["id"], {"id": "b", "full_name": "B"})
        blocking = await assign("b")
        approve = server.SwapActionIn(action="approve")
        with pytest.raises(HTTPException) as conflict:
            await server.admin_swap_decision(swap["id"], approve, ADMIN)
        assert conflict.value.status_code == 409
        assert await db.shifts.find_one({"id": shift_id, "user_id": "a"})
        assert await db.shift_swaps.find_one({"id": swap["id"], "status": "accepted"})
        await server.admin_delete_shift(blocking["id"], ADMIN)
        await server.admin_swap_decision(swap["id"], approve, ADMIN)
        assert await db.shifts.find_one({"id": shift_id, "user_id": "b"})
        assert await db.open_shifts.find_one({"claimed_by": ["b"], "waitlist": []})
        await server.cancel_claim(source["id"], {"id": "b"})
        assert await db.shifts.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


def test_on_duty_shift_cannot_be_swapped_deleted_or_reassigned(replica, monkeypatch):
    async def scenario(db):
        shift = await assign("a")
        swap = await server.request_swap(shift["id"], server.SwapRequestIn(), {"id": "a", "full_name": "A"})
        entry = {"id": "entry", "user_id": "a", "shift_id": shift["id"], "clock_out": None}
        await server.schedules.run(lambda s: server.schedules.start_clock(shift, entry, s))
        assert await db.shift_swaps.find_one({"id": swap["id"], "status": "cancelled"})
        with pytest.raises(HTTPException) as conflict:
            await server.admin_update_shift(shift["id"], server.AdminUpdateShiftIn(user_id="b"), ADMIN)
        assert conflict.value.status_code == 409
        with pytest.raises(HTTPException) as conflict:
            await server.admin_delete_shift(shift["id"], ADMIN)
        assert conflict.value.status_code == 409
        update = {"clock_out": END, "hours_worked": 8}
        await server.schedules.run(lambda s: server.schedules.update_clock(entry, update, s))
        assert await db.shifts.find_one({"id": shift["id"], "status": "completed", "hours_worked": 8})
    exercise(replica, monkeypatch, scenario)


def test_waitlist_skips_conflict_and_releases_cancelled_claim(replica, monkeypatch):
    async def scenario(db):
        source = await open_shift()
        claim = await server.claim_shift(source["id"], {"id": "a"})
        for uid in "bc":
            assert await server.claim_shift(source["id"], {"id": uid}) == {"status": "waitlisted"}
        await assign("b")
        await server.admin_update_shift(claim["shift_id"], server.AdminUpdateShiftIn(status="cancelled"), ADMIN)
        assert await db.open_shifts.find_one({"claimed_by": ["c"], "waitlist": []})
        assert await db.shifts.count_documents({"claimed_from_open": source["id"]}) == 1
        await server.cancel_claim(source["id"], {"id": "c"})
        assert (await server.claim_shift(source["id"], {"id": "a"}))["status"] == "claimed"
    exercise(replica, monkeypatch, scenario)


def test_reassignment_and_failed_commit_do_not_leave_partial_state(replica, monkeypatch):
    async def scenario(db):
        first = await assign("a")
        await assign("b")
        with pytest.raises(HTTPException) as conflict:
            await server.admin_update_shift(first["id"], server.AdminUpdateShiftIn(user_id="b"), ADMIN)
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
