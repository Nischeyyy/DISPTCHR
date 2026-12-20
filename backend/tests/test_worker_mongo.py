"""Notification recovery tests. Only use a temporary, loopback MongoDB."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from motor.motor_asyncio import AsyncIOMotorClient

import job_worker as worker
from jobs import enqueue, job_document

pytestmark = pytest.mark.skipif(not os.getenv("DISPTCHR_TEST_MONGO_PORT"), reason="Disposable MongoDB required")


def run_disposable(scenario):
    async def run():
        client = AsyncIOMotorClient("127.0.0.1", int(os.environ["DISPTCHR_TEST_MONGO_PORT"]),
                                    serverSelectionTimeoutMS=3000)
        db = client["disptchr_worker_test_" + uuid.uuid4().hex]
        try:
            await scenario(db)
        finally:
            await client.drop_database(db.name)
            client.close()
    asyncio.run(run())


async def seed(db, count=1):
    await db.users.insert_one({"id": "guard", "role": "employee"})
    for i in range(count):
        session = {"user_id": "guard", "family_id": f"session-{i}",
                   "expires_at": datetime.now(timezone.utc) + timedelta(days=1)}
        await db.push_devices.insert_one({**session, "_id": f"device-{i}", "registration_id": f"reg-{i}",
                                          "device_token": f"token-{i}"})
        await db.refresh_tokens.insert_one(session)
    await enqueue(db, "push", {"recipients": ["guard"], "data": {"title": "Test", "message": "Update"}})


async def next_job(db):
    await db.notification_jobs.update_one({}, {"$set": {"available_at": "2000-01-01"}})
    return await worker.claim_job(db)


class Provider:
    def __init__(self, *results):
        self.calls = []
        self.results = iter(results)

    async def post(self, path, json):
        self.calls.append((path, json))
        return httpx.Response(200, request=httpx.Request("POST", "https://example.invalid"),
                              json={"data": next(self.results)})


def test_partial_failure_survives_restart_and_late_receipts():
    async def scenario(db):
        await seed(db, 3)
        provider = Provider(
            [{"status": "ok", "id": "t0"}, {"status": "error"}, {"status": "ok", "id": "t2"}],
            [{"status": "ok", "id": "t1"}],
            {"t0": {"status": "ok"}, "t2": {"status": "error", "details": {"error": "DeviceNotRegistered"}}},
            {"t1": {"status": "ok"}},
        )
        await worker.process_job(db, await worker.claim_job(db), provider)
        queued = await db.notification_jobs.find_one({})
        assert queued["status"] == "queued" and len(queued["tickets"]) == 2
        assert await worker.claim_job(db) is None
        await worker.process_job(db, await next_job(db), provider)
        assert [msg["to"] for msg in provider.calls[1][1]] == ["token-1"]
        waiting = await db.notification_jobs.find_one({})
        assert waiting["phase"] == "receipts" and waiting["accepted_count"] == 3 and "payload" not in waiting
        await db.push_devices.update_one({"_id": "device-2"}, {"$set": {"registration_id": "new-owner"}})
        await worker.process_job(db, await next_job(db), provider)
        await worker.process_job(db, await next_job(db), provider)
        assert provider.calls[3] == ("/--/api/v2/push/getReceipts", {"ids": ["t1"]})
        assert await db.push_devices.count_documents({}) == 3
        result = await db.notification_jobs.find_one({})
        assert result["status"] == "dead" and result["receipt_ok"] == 2 and result["receipt_errors"] == 1
        assert "tickets" not in result and "payload" not in result
    run_disposable(scenario)


def test_expired_worker_cannot_overwrite_new_lease():
    async def scenario(db):
        await seed(db)
        first = await worker.claim_job(db)
        assert await worker.claim_job(db) is None
        await db.notification_jobs.update_one({}, {"$set": {"leased_until": "2000-01-01"}})
        second = await worker.claim_job(db)
        assert first["lease_id"] != second["lease_id"]
        with pytest.raises(worker.LostLease):
            await worker.checkpoint(db, first, {"$set": {"status": "completed"}})
        assert (await db.notification_jobs.find_one({}))["lease_id"] == second["lease_id"]
    run_disposable(scenario)


def test_dispatch_checks_preferences_status_owner_and_session():
    async def scenario(db):
        await seed(db, 2)

        async def devices():
            return [item["_id"] async for page in worker.active_devices(db, ["guard"]) for item in page]

        assert await devices() == ["device-0", "device-1"]
        await db.users.update_one({}, {"$set": {"preferences.push_notifications": False}})
        assert not await devices()
        await db.users.update_one({}, {"$set": {"preferences.push_notifications": True, "access_status": "disabled"}})
        assert not await devices()
        await db.users.update_one({}, {"$set": {"access_status": "active"}})
        await db.refresh_tokens.delete_one({"family_id": "session-0"})
        assert await devices() == ["device-1"]
        await db.push_devices.update_one({"_id": "device-1"}, {"$set": {"user_id": "other"}})
        assert not await devices()
    run_disposable(scenario)


def test_reassignment_before_dispatch_never_sends_to_previous_guard(monkeypatch):
    async def scenario(db):
        await seed(db, 2)
        original = worker.active_devices

        async def handover(db, recipients, preference=None):
            async for page in original(db, recipients, preference):
                assert len(page) == 2
                await db.push_devices.update_one({"_id": "device-0"}, {"$set": {
                    "user_id": "next-guard", "family_id": "new-session", "registration_id": "replacement",
                }})
                yield page

        monkeypatch.setattr(worker, "active_devices", handover)
        provider = Provider([{"status": "ok", "id": "t1"}])
        await worker.process_job(db, await worker.claim_job(db), provider)
        assert [m["to"] for m in provider.calls[0][1]] == ["token-1"]
        job = await db.notification_jobs.find_one({})
        assert job["tickets"] == [{"device": "device-1", "registration": "reg-1", "ticket": "t1"}]

    run_disposable(scenario)


def test_sos_delivery_rechecks_access_and_alert_state(monkeypatch):
    from unittest.mock import AsyncMock
    email = AsyncMock(return_value=True)
    monkeypatch.setattr(worker.notif, "send_email", email)

    async def scenario(db):
        manager = {"id": "director", "email": "recipient@example.invalid", "access_status": "active",
                   "role": "admin", "manager_permissions": ["sos.manage"]}
        await db.users.insert_one(manager)
        await db.sos_alerts.insert_one({"id": "emergency", "status": "active", "site_id": "site"})
        await db.sites.insert_one({"id": "site", "manager_ids": ["director"], "assignment_scope": "selected"})
        await enqueue(db, "email", {"to": manager["email"], "subject": "SOS", "html": "Alert"},
                      "sos:emergency:email:director")
        job = await worker.claim_job(db)
        await worker.check_sos_recipient(db, job)
        for collection, change in (
            (db.users, {"access_status": "disabled"}), (db.users, {"manager_permissions": []}),
            (db.users, {"email": "changed@example.invalid"}), (db.sites, {"manager_ids": []}),
        ):
            original = await collection.find_one_and_update({}, {"$set": change})
            with pytest.raises(worker.Suppressed):
                await worker.check_sos_recipient(db, job)
            await collection.replace_one({}, original)
        await db.sos_alerts.update_one({}, {"$set": {"status": "resolved"}})
        await worker.process_job(db, job, Provider())
        result = await db.notification_jobs.find_one({})
        assert result["status"] == "suppressed" and "payload" not in result
        email.assert_not_awaited()
    run_disposable(scenario)


def test_delivery_metrics_exclude_future_retries_and_acknowledged_alerts(monkeypatch):
    import server

    async def scenario(db):
        monkeypatch.setattr(server, "db", db)
        await seed(db)
        await db.notification_jobs.insert_many([
            {"status": "dead"}, {"status": "processing", "leased_until": "2001-01-01"},
            {"status": "queued", "available_at": "2999-01-01"},
        ])
        now = datetime.now(timezone.utc)
        await db.sos_alerts.insert_many([
            {"status": "active", "created_at": (now - timedelta(minutes=2)).isoformat()},
            {"status": "acknowledged", "created_at": (now - timedelta(days=1)).isoformat()},
        ])
        assert await server.collect_delivery_metrics() == (1, None, 0)
        assert server.NOTIFICATION_DUE._value.get() == 2
        assert server.SOS_UNACKNOWLEDGED._value.get() == 1
        assert 120 <= server.SOS_OLDEST._value.get() < 300
        await worker.heartbeat(db)
        assert (await server.collect_delivery_metrics())[1] is not None
    run_disposable(scenario)


def test_foreign_worker_cannot_deliver_or_report_ready(monkeypatch):
    from unittest.mock import AsyncMock
    import server
    import notification_reviews
    from worker_healthcheck import local_worker_healthy

    async def scenario(db):
        monkeypatch.setattr(server, "db", db)
        monkeypatch.setenv("APP_ENV", "staging")
        await worker.heartbeat(db)
        # Simulate existing records from an older deployment or a restore.
        await db.notification_jobs.insert_many([
            job_document("email", {"to": "private@example.invalid", "subject": "notice", "html": "private"}),
            job_document("push", {"recipients": ["guard"]}),
        ])
        await db.notification_jobs.update_one({"kind": "push"}, {"$set": {
            "phase": "receipts", "tickets": [{"ticket": "private"}]}})
        assert await db.notification_jobs.count_documents({"delivery_environment": "staging"}) == 2
        monkeypatch.setenv("APP_ENV", "production")
        monkeypatch.setattr(server, "APP_ENV", "production")
        monkeypatch.setattr(worker.notif, "APP_ENV", "production")
        monkeypatch.setattr(worker.notif, "send_email", AsyncMock())
        assert not await local_worker_healthy(db)
        assert (await server.collect_delivery_metrics())[1] is None
        await worker.heartbeat(db)
        assert await local_worker_healthy(db)
        provider = Provider()
        for _ in range(2):
            await worker.process_job(db, await worker.claim_job(db), provider)
        assert await worker.claim_job(db) is None
        worker.notif.send_email.assert_not_awaited()
        assert not provider.calls
        assert await db.notification_jobs.count_documents(notification_reviews.PENDING) == 2
        async for item in db.notification_jobs.find({}):
            assert notification_reviews.summary(item)["environment_blocked"] is True
            assert not {"payload", "tickets", "lease_id", "leased_until"}.intersection(item)
    run_disposable(scenario)


def test_worker_health_does_not_borrow_another_containers_heartbeat(monkeypatch):
    import server
    import worker_status
    from worker_healthcheck import local_worker_healthy

    async def scenario(db):
        monkeypatch.setattr(server, "db", db)
        monkeypatch.setattr(worker_status, "gethostname", lambda: "replica-one")
        await worker.heartbeat(db)
        assert await local_worker_healthy(db)
        monkeypatch.setattr(worker_status, "gethostname", lambda: "replica-two")
        assert not await local_worker_healthy(db)
        await worker.heartbeat(db)
        assert await db.worker_health.count_documents({}) == 2
        assert await local_worker_healthy(db)
        await db.worker_health.update_one({"_id": worker_status.instance_id()},
            {"$set": {"heartbeat_at": (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()}})
        assert not await local_worker_healthy(db)
        assert (await server.collect_delivery_metrics())[1] < 90
    run_disposable(scenario)


def test_successful_receipt_completes_job():
    async def scenario(db):
        await seed(db)
        provider = Provider([{"status": "ok", "id": "a"}], {"a": {"status": "ok"}})
        await worker.process_job(db, await worker.claim_job(db), provider)
        await worker.process_job(db, await next_job(db), provider)
        result = await db.notification_jobs.find_one({})
        assert result["status"] == "completed" and result["receipt_ok"] == 1
        assert "tickets" not in result and "payload" not in result
    run_disposable(scenario)


def test_shift_reminder_retries_keep_one_read_item_and_expire_at_start():
    from jobs import schedule_reminder

    async def scenario(db):
        await seed(db)
        await db.notification_jobs.delete_many({})
        start = datetime.now(timezone.utc) + timedelta(minutes=30)
        shift = {"id": "shift-123", "user_id": "guard", "status": "scheduled", "start": start.isoformat()}
        await db.shifts.insert_one(shift)
        await schedule_reminder(db, shift, None)
        provider = Provider([{"status": "error"}], [{"status": "ok", "id": "t1"}], {"t1": {"status": "ok"}})
        await worker.process_job(db, await worker.claim_job(db), provider)
        assert (await db.notifications.update_one({}, {"$set": {"read": True}})).matched_count == 1
        await worker.process_job(db, await next_job(db), provider)
        await worker.process_job(db, await next_job(db), provider)
        assert (await db.notification_jobs.find_one({}))["status"] == "completed"
        item, = await db.notifications.find({}).to_list(10)
        assert item["read"] and item["shift_id"] == shift["id"]
        for _, messages in provider.calls[:2]:
            assert messages[0]["expiration"] == int(start.timestamp())
            assert messages[0]["data"] == {"screen": "notifications"}
            assert shift["id"] not in str(messages)
    run_disposable(scenario)


def test_reply_with_push_off_is_inbox_only_and_disabled_user_is_skipped():
    async def scenario(db):
        await seed(db)
        await db.notification_jobs.delete_many({})
        await db.community_posts.insert_one({"id": "post", "author_id": "guard", "comments": [{"id": "c"}]})
        payload = {"post_id": "post", "comment_id": "c", "recipients": ["guard"]}
        provider = Provider()
        await db.users.update_one({}, {"$set": {"preferences.push_notifications": False}})
        await enqueue(db, "community_reply", payload)
        await worker.process_job(db, await worker.claim_job(db), provider)
        assert await db.notifications.count_documents({"user_id": "guard", "post_id": "post"}) == 1
        await db.users.update_one({}, {"$set": {"preferences.push_notifications": True, "access_status": "disabled"}})
        await enqueue(db, "community_reply", payload)
        await worker.process_job(db, await worker.claim_job(db), provider)
        assert await db.notification_jobs.count_documents({"status": "suppressed"}) == 1
        assert await db.notifications.count_documents({}) == 1
        assert not provider.calls
    run_disposable(scenario)
