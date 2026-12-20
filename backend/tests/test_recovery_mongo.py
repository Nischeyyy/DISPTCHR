"""Guard recovery over HTTP against a temporary replica set. Only email is intercepted."""
import asyncio
import os
import re
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import httpx
import pytest
from test_schedule_mongo import exercise, replica  # noqa: F401

import job_worker
import jobs
import server
from verify_recovery import VerificationFailure, apply_review, held_jobs, invalidate_access, review_row

pytestmark = pytest.mark.skipif(os.getenv("DISPTCHR_SCHEDULE_TESTS") != "1", reason="Requires mongod")


def client(number):
    transport = httpx.ASGITransport(app=server.app, client=(f"127.0.1.{number}", 1234))
    return httpx.AsyncClient(base_url="http://test/api/auth/", transport=transport)


def test_trial_reset_is_unavailable_for_every_address(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setattr(server.notif, "STAGING", True)
        async with client(26) as api:
            for email in ("a@example.com", "unknown@example.com"):
                response = await api.post("forgot-password", json={"email": email})
                assert response.status_code == 503
                assert "disabled in this trial" in response.json()["detail"]
        assert await db.password_resets.count_documents({}) == 0
        assert await db.notification_jobs.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


async def request_code(api, email="a@example.com"):
    response = await api.post("forgot-password", json={"email": email})
    assert response.status_code == 200
    assert response.json() == {"status": "if_registered_email_sent"}


async def deliver(db, status):
    job = await job_worker.claim_job(db)
    assert job["kind"] == "password_reset"
    assert set(job["payload"]) == {"user_id", "request_id"}
    await job_worker.process_job(db, job, None)
    result = await db.notification_jobs.find_one({"id": job["id"]})
    assert result["status"] == status
    if status != "queued":
        assert "payload" not in result
    return result


def sent_code(send):
    address, subject, html, text = send.await_args.args
    assert address == "a@example.com"
    assert send.await_args.kwargs["disable_tracking"]
    link = re.search(r"disptchr://reset-password\?token=([A-Za-z0-9_-]{43})", text)
    assert link and link[0] in html and text.count(link[1]) == 2
    return link[1]


def test_restored_access_is_invalidated_without_disabling_accounts(replica, monkeypatch):
    send = AsyncMock(return_value=True)
    monkeypatch.setattr(server.notif, "send_email", send)

    async def scenario(db):
        login = {"email": "a@example.com", "password": "restore-test-password"}
        await db.users.update_one({"id": "a"}, {"$set": {"hashed_password": server.hash_password(login["password"])}})
        async with client(21) as api:
            auth = (await api.post("login", json=login)).json()
            headers = {"Authorization": "Bearer " + auth["access_token"]}
            assert (await api.get("me", headers=headers)).status_code == 200
            await request_code(api)
            await deliver(db, "completed")
            code = sent_code(send)
            await db.manager_sessions.insert_one({"id": "old-manager-session"})
            await db.push_devices.insert_one({"user_id": "a"})
            await db.worker_health.insert_one({"worker": "notifications"})
            counts = await asyncio.to_thread(invalidate_access, db.delegate)
            assert counts == {"manager_sessions": 1, "refresh_tokens": 1, "password_resets": 1,
                              "push_devices": 1, "worker_health": 1, "notifications_held": 0}
            assert (await api.get("me", headers=headers)).status_code == 401
            assert (await api.post("refresh", json={"refresh_token": auth["refresh_token"]})).status_code == 401
            reset = await api.post("reset-password", json={"token": code, "new_password": "rejected-test-password"})
            assert reset.status_code == 400
            assert (await api.post("login", json=login)).status_code == 200

    exercise(replica, monkeypatch, scenario)


def test_restored_jobs_require_exact_review_before_resume(replica, monkeypatch):
    async def scenario(db):
        now = datetime.now(timezone.utc)
        shift = {"id": "later", "start": (now + timedelta(days=51)).isoformat(), "user_id": "a", "status": "scheduled"}
        await db.shifts.insert_one(shift)
        await jobs.schedule_reminder(db, shift, None)
        email = jobs.job_document("email", {"to": "hidden@example.com", "html": "private content"})
        push = jobs.job_document("push", {})
        push.update(status="processing", phase="receipts", lease_id="old", leased_until=now.isoformat(),
                    tickets=[{"ticket": "hidden-ticket"}], attempts=2)
        reset = jobs.job_document("password_reset", {"user_id": "a"})
        done = jobs.job_document("sms", {})
        done["status"] = "completed"
        await db.notification_jobs.insert_many([email, push, reset, done])
        result = await asyncio.to_thread(invalidate_access, db.delegate)
        assert result["notifications_held"] == 4
        assert await job_worker.claim_job(db) is None
        assert await server.collect_delivery_metrics() == (0, None, 4)
        assert server.NOTIFICATION_HELD_JOBS._value.get() == 4
        monkeypatch.setattr(server, "IS_HOSTED", True)
        monkeypatch.setattr(server, "redis_client", AsyncMock())
        monkeypatch.setattr(server.storage, "healthcheck", AsyncMock())
        monkeypatch.setattr(server.malware_scanner, "healthcheck", AsyncMock())
        await job_worker.heartbeat(db)
        async with client(22) as api:
            assert (await api.get("http://test/api/health")).status_code == 503
        assert await db.notification_jobs.find_one({"id": done["id"]}) == done
        with pytest.raises(job_worker.LostLease):
            await job_worker.checkpoint(db, push, {"$set": {"status": "completed"}})

        def review():
            return [{**review_row(j), "decision": "resume" if j["kind"] == "push" else "discard"}
                    for j in held_jobs(db.delegate)]

        first = await asyncio.to_thread(review)
        for private in ("hidden@example.com", "private content", "hidden-ticket"):
            assert private not in str(first)
        await asyncio.to_thread(invalidate_access, db.delegate)
        rows = await asyncio.to_thread(review)
        await db.notification_jobs.update_one({"id": email["id"]}, {"$set": {"payload.html": "edited"}})
        with pytest.raises(VerificationFailure):
            await asyncio.to_thread(apply_review, db.delegate, rows)
        rows = await asyncio.to_thread(review)
        invalid_reset = [{**r, "decision": "resume"} if r["kind"] == "password_reset" else r for r in rows]
        for invalid in (first, rows[1:], rows + rows[:1], invalid_reset, [{**rows[0], "decision": None}, *rows[1:]]):
            with pytest.raises(VerificationFailure):
                await asyncio.to_thread(apply_review, db.delegate, invalid)
            assert await db.notification_jobs.count_documents({"status": "recovery_hold"}) == 4
        assert await asyncio.to_thread(apply_review, db.delegate, rows) == {"resume": 1, "discard": 3}
        with pytest.raises(VerificationFailure):
            await asyncio.to_thread(apply_review, db.delegate, rows)
        assert (await server.collect_delivery_metrics())[2] == 0
        await job_worker.heartbeat(db)
        async with client(22) as api:
            status = await api.get("http://test/api/health")
            assert status.status_code == 200 and status.json()["dependencies"]["notification_held_jobs"] == 0
        assert not await db.notification_jobs.find_one({"status": "discarded", "payload": {"$exists": True}})
        reminder = await db.notification_jobs.find_one({"kind": "shift_reminder"})
        assert reminder["purge_at"].replace(tzinfo=timezone.utc) > now + timedelta(days=51)
        await jobs.backfill_reminders(db)
        resumed = await job_worker.claim_job(db)
        assert resumed["id"] == push["id"] and resumed["lease_id"] != "old"
        assert resumed["phase"] == "receipts" and resumed["tickets"] == push["tickets"] and resumed["attempts"] == 2
        assert await job_worker.claim_job(db) is None

    exercise(replica, monkeypatch, scenario)


def test_guard_recovery_replay_and_session_revocation(replica, monkeypatch):
    send = AsyncMock(return_value=True)
    monkeypatch.setattr(server.notif, "send_email", send)

    async def scenario(db):
        original = {"email": "a@example.com", "password": "old-test-password"}
        await db.users.update_one({"id": "a"}, {"$set": {"hashed_password": server.hash_password(original["password"])}})
        async with client(1) as api:
            auth = (await api.post("login", json=original)).json()
            headers = {"Authorization": "Bearer " + auth["access_token"]}
            assert (await api.get("me", headers=headers)).status_code == 200
            await request_code(api)
            await request_code(api)
            await deliver(db, "suppressed")
            send.assert_not_awaited()
            await deliver(db, "completed")
            code = sent_code(send)
            assert code not in str(await db.password_resets.find_one({}))
            assert code not in str(await db.notification_jobs.find({}).to_list(10))
            body = {"token": code, "new_password": "new-test-password"}
            results = await asyncio.gather(*(api.post("reset-password", json=body) for _ in range(2)))
            assert sorted(r.status_code for r in results) == [200, 400]
            assert (await api.get("me", headers=headers)).status_code == 401
            assert (await api.post("refresh", json={"refresh_token": auth["refresh_token"]})).status_code == 401
            assert (await api.post("login", json=original)).status_code == 401
            login = await api.post("login", json={**original, "password": body["new_password"]})
            assert login.status_code == 200 and "password_version" not in login.json()["user"]
            assert await db.access_audit.count_documents({"action": "employee.password_reset"}) == 1
    exercise(replica, monkeypatch, scenario)


def test_ineligible_and_expired_requests_do_not_send(replica, monkeypatch):
    send = AsyncMock(return_value=True)
    monkeypatch.setattr(server.notif, "send_email", send)

    async def scenario(db):
        await db.users.update_one({"id": "b"}, {"$set": {"role": "admin"}})
        await db.users.update_one({"id": "c"}, {"$set": {"access_status": "disabled"}})
        async with client(2) as api:
            for email in ["b@example.com", "c@example.com", "absent@example.com"]:
                await request_code(api, email)
            assert not await db.password_resets.find_one({})
            assert not await db.notification_jobs.find_one({})
            await request_code(api)
            await db.password_resets.update_one({}, {"$set": {"expires_at": datetime.now(timezone.utc) - timedelta(minutes=1)}})
            await deliver(db, "suppressed")
            await request_code(api)
            await db.users.update_one({"id": "a"}, {"$set": {"email": "different@example.com"}})
            await deliver(db, "suppressed")
            send.assert_not_awaited()
    exercise(replica, monkeypatch, scenario)


def test_delivery_retry_and_manager_reset_cancel_stale_codes(replica, monkeypatch):
    send = AsyncMock(side_effect=[False, True, True])
    monkeypatch.setattr(server.notif, "send_email", send)

    async def scenario(db):
        async with client(3) as api:
            await request_code(api)
            job = await deliver(db, "queued")
            failed = sent_code(send)
            assert failed not in str(job)
            await db.notification_jobs.update_one({"id": job["id"]}, {"$set": {"available_at": "2000-01-01"}})
            await deliver(db, "completed")
            current = sent_code(send)
            assert current != failed
            await server.admin_update_guard("a", server.AdminUpdateGuardIn(expected_revision=0, password="manager-supplied"), {"id": "m"})
            assert await db.password_resets.count_documents({}) == 0
            await request_code(api)
            await deliver(db, "completed")
            latest = sent_code(send)
            await server.control_update_employee("a", server.ControlEmployeeUpdateIn(expected_revision=1, status="disabled"), {})
            await server.control_update_employee("a", server.ControlEmployeeUpdateIn(expected_revision=2, status="active"), {})
            for token in [failed, current, latest]:
                response = await api.post("reset-password", json={"token": token, "new_password": "invalid-attempt"})
                assert response.status_code == 400
    exercise(replica, monkeypatch, scenario)


def test_change_password_handles_typo_then_revokes_every_session(replica, monkeypatch):
    async def scenario(db):
        credentials = {"email": "a@example.com", "password": "old-test-password"}
        await db.users.update_one({"id": "a"}, {"$set": {"hashed_password": server.hash_password(credentials["password"])}})
        async with client(4) as api:
            sessions = [(await api.post("login", json=credentials)).json() for _ in range(2)]
            headers = [{"Authorization": "Bearer " + session["access_token"]} for session in sessions]
            body = {"current_password": "typo", "new_password": "updated-test-password"}
            assert (await api.post("change-password", headers=headers[0], json=body)).status_code == 400
            assert (await api.get("me", headers=headers[0])).status_code == 200
            await request_code(api)
            body["current_password"] = credentials["password"]
            assert (await api.post("change-password", headers=headers[0], json=body)).status_code == 200
            for header in headers:
                assert (await api.get("me", headers=header)).status_code == 401
            await deliver(db, "suppressed")
    exercise(replica, monkeypatch, scenario)


def test_reset_during_sign_in_does_not_leave_a_session(replica, monkeypatch):
    async def scenario(db):
        credentials = {"email": "a@example.com", "password": "old-test-password"}
        await db.users.update_one({"id": "a"}, {"$set": {"hashed_password": server.hash_password(credentials["password"])}})
        create = server.create_refresh_token

        async def concurrent_reset(uid, family):
            await server.control_reset_employee_password(
                uid, server.ControlEmployeePasswordResetIn(expected_revision=0, new_password="director-replacement"), {})
            return await create(uid, family)

        monkeypatch.setattr(server, "create_refresh_token", concurrent_reset)
        async with client(5) as api:
            assert (await api.post("login", json=credentials)).status_code == 401
            assert await db.refresh_tokens.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


def test_offline_logout_ticket_revokes_only_its_own_device_session(replica, monkeypatch):
    async def scenario(db):
        async with client(6) as api:
            async def sign_in(uid):
                password = "disposable-test-password"
                await db.users.update_one({"id": uid}, {"$set": {"hashed_password": server.hash_password(password)}})
                response = await api.post("login", json={"email": uid + "@example.com", "password": password})
                assert response.status_code == 200
                return response.json()

            def bearer(auth):
                return {"Authorization": "Bearer " + auth["access_token"]}

            first = await sign_in("a")
            second = await sign_in("a")
            ticket = first["logout_ticket"]
            family = (await db.refresh_tokens.find_one({"logout_digest": server.refresh_token_digest(ticket)}))["family_id"]
            assert ticket not in str(await db.refresh_tokens.find({}).to_list(10))
            assert (await api.post("refresh", json={"refresh_token": ticket})).status_code == 401
            assert (await api.get("me", headers={"Authorization": "Bearer " + ticket})).status_code == 401
            device = {"device_token": "ExpoPushToken[shared-phone-test]", "platform": "ios"}
            assert (await api.post("http://test/api/register-push", json=device, headers=bearer(first))).status_code == 201
            rotated = (await api.post("refresh", json={"refresh_token": first["refresh_token"]})).json()
            assert rotated["logout_ticket"] != ticket
            # The next guard signs in before the first guard's queued logout arrives.
            other = await sign_in("b")
            assert (await api.post("http://test/api/register-push", json=device, headers=bearer(other))).status_code == 201
            for _ in range(2):
                assert (await api.post("logout-native", json={"logout_ticket": ticket})).status_code == 204
            assert (await api.get("me", headers=bearer(rotated))).status_code == 401
            assert (await api.post("refresh", json={"refresh_token": rotated["refresh_token"]})).status_code == 401
            for session in (second, other):
                assert (await api.get("me", headers=bearer(session))).status_code == 200
            # A registration can have passed request authentication before the logout committed.
            from types import SimpleNamespace
            stale = SimpleNamespace(state=SimpleNamespace(employee_session=family))
            with pytest.raises(server.HTTPException) as error:
                await server.register_push(stale, server.RegisterPushIn(**device), {"id": "a"})
            assert error.value.status_code == 401
            assert (await db.push_devices.find_one({}))["user_id"] == "b"
            assert (await api.post("logout-native", json={"logout_ticket": other["logout_ticket"]})).status_code == 204
            assert await db.push_devices.count_documents({}) == 0
    exercise(replica, monkeypatch, scenario)


def test_concurrent_director_edits_and_stale_mfa_reset(replica, monkeypatch):
    async def scenario(db):
        monkeypatch.setitem(server.COMPANY, "monogram", "DS")
        manager = await server.control_create_manager(server.ControlManagerCreateIn(
            email="supervisor@example.com", password="test-only-password", full_name="Test Manager",
            permissions=["dashboard.view"]), {"id": "director"})
        uid = manager["id"]
        stored = await db.users.find_one({"id": uid})
        assert stored["employee_number"].startswith("DS-M-")
        assert manager["access_revision"] == 0
        changes = [server.ControlManagerUpdateIn(expected_revision=0, **fields)
                   for fields in ({"permissions": []}, {"status": "disabled"})]
        results = await asyncio.gather(*(server.control_update_manager(uid, change, {"id": str(i)})
                                         for i, change in enumerate(changes)), return_exceptions=True)
        assert sum(isinstance(r, server.HTTPException) and r.status_code == 409 for r in results) == 1
        saved, = [r for r in results if isinstance(r, dict)]
        assert saved["access_revision"] == 1
        with pytest.raises(server.HTTPException) as error:
            await server.control_reset_manager_mfa(uid, server.AccessChange(expected_revision=0), {})
        assert error.value.status_code == 409
        assert (await db.users.find_one({"id": uid}))["mfa_secret_encrypted"] == stored["mfa_secret_encrypted"]
        events = await db.access_audit.find({"manager_id": uid}).to_list(10)
        assert len(events) == 2
        assert next(e for e in events if e["action"] == "manager.access_updated")["after"] == saved
        for secret in ("hashed_password", "password_version", "mfa_recovery_hashes", manager["mfa_setup"]["secret"]):
            assert secret not in str(events)
    exercise(replica, monkeypatch, scenario)


def test_audit_failure_rolls_back_creation_and_revocation(replica, monkeypatch):
    async def scenario(db):
        collection = type(db.access_audit)
        insert_one = collection.insert_one

        async def fail_audit(self, *args, **kwargs):
            if self.name == "access_audit":
                raise RuntimeError("Audit unavailable")
            return await insert_one(self, *args, **kwargs)

        disable = server.ControlEmployeeUpdateIn(expected_revision=0, status="disabled")
        await db.refresh_tokens.insert_one({"user_id": "a", "revoked_at": None})
        await db.password_resets.insert_one({"user_id": "a"})
        await db.push_devices.insert_one({"user_id": "a"})
        with monkeypatch.context() as patch:
            patch.setattr(collection, "insert_one", fail_audit)
            with pytest.raises(RuntimeError, match="Audit unavailable"):
                await server.control_update_employee("a", disable, {})
            with pytest.raises(RuntimeError, match="Audit unavailable"):
                await server.admin_create_guard(server.AdminCreateGuardIn(
                    email="new@example.com", full_name="New Guard", password="new-guard-password"), {"id": "m"})
        assert await db.users.find_one({"email": "new@example.com"}) is None
        assert await db.users.find_one({"id": "a", "access_status": "active", "access_revision": {"$exists": False}})
        assert await db.refresh_tokens.find_one({"user_id": "a", "revoked_at": None})
        assert await db.password_resets.find_one({"user_id": "a"})
        assert await db.push_devices.find_one({"user_id": "a"})
        result = await server.control_update_employee("a", disable, {})
        assert result["access_revision"] == 1 and result["status"] == "disabled"
        assert (await db.refresh_tokens.find_one({"user_id": "a"}))["revoked_at"]
        assert not await db.password_resets.find_one({"user_id": "a"})
        assert not await db.push_devices.find_one({"user_id": "a"})
        with pytest.raises(server.HTTPException) as error:
            await server.admin_update_guard("a", server.AdminUpdateGuardIn(
                expected_revision=0, full_name="Stale edit"), {"id": "m"})
        assert error.value.status_code == 409
        assert await db.access_audit.count_documents({}) == 1
    exercise(replica, monkeypatch, scenario)
