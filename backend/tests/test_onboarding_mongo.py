"""Run the guard flow over HTTP against a temporary loopback MongoDB replica."""
import asyncio
import os
from datetime import timedelta

import httpx
import pytest

import server
from test_schedule_mongo import exercise, replica  # noqa: F401

pytestmark = pytest.mark.skipif(os.getenv("DISPTCHR_SCHEDULE_TESTS") != "1", reason="Requires mongod")

STEPS = {
    "documents": {"type": "security_licence", "name": "Test card", "number": "00001234", "expiry": "2030-04-30"},
    "sin": {"sin": "000 000 000"},
    "direct-deposit": {"institution": "001", "transit": "00234", "account": "0000123456"},
    "emergency-contact": {"name": "Example", "phone": "4165550100", "relation": "Sibling"},
    "agreements": {"signed": True},
}


async def session_headers(db, uid="a", manager=False):
    sid = "session-" + uid
    if manager:
        await db.users.update_one({"id": uid}, {"$set": {"role": "admin", "manager_permissions": ["guards.manage"]}})
        await db.manager_sessions.insert_one({"id": sid, "user_id": uid, "expires_at": server.now_utc() + timedelta(hours=1)})
    else:
        await server.create_refresh_token(uid, sid)
    token = server.create_access_token(uid, f"{uid}@example.com", "admin" if manager else "employee", session_id=sid)
    return {"Authorization": "Bearer " + token}


def client():
    return httpx.AsyncClient(base_url="http://test/api/", transport=httpx.ASGITransport(app=server.app))


@pytest.mark.parametrize("last", STEPS)
def test_every_finish_order(replica, monkeypatch, last):
    async def scenario(db):
        guard = await session_headers(db)
        manager = await session_headers(db, "b", manager=True)
        async with client() as api:
            for i, step in enumerate([s for s in STEPS if s != last] + [last], start=1):
                result = await api.post("onboarding/" + step, json=STEPS[step], headers=guard)
                assert result.status_code == 201, result.text
                assert result.json()["percent"] == 20 * i
                assert (await api.get("onboarding/status", headers=guard)).json() == result.json()
                me = (await api.get("auth/me", headers=guard)).json()
                assert bool(me.get("onboarding_complete")) == (i == 5)
                detail = (await api.get("admin/guards/a", headers=manager)).json()
                assert bool(detail["guard"].get("onboarding_complete")) == (i == 5)
                assert {k: detail["onboarding"][k] for k in server.ONBOARDING_STEPS} == result.json()["status"]
                assert not any(field in view for field in server.SENSITIVE_USER_FIELDS for view in (me, detail["guard"]))
                assert server.employee_access_view(detail["guard"])["onboarding_complete"] == (i == 5)

            stored = await db.users.find_one({"id": "a"})
            assert stored["sin_encrypted"] and stored["direct_deposit_encrypted"]
            assert "sin" not in stored and "direct_deposit" not in stored
            assert len((await db.onboarding.find_one({"user_id": "a"}))["submitted_at"]) == 5
            assert (await api.put("admin/guards/a", headers=manager, json={"onboarding_complete": False})).status_code == 422
            assert (await api.get("onboarding/status", headers=manager)).status_code == 403
            assert (await api.post("onboarding/sin", json=STEPS["sin"], headers=manager)).status_code == 403
    exercise(replica, monkeypatch, scenario)


def test_duplicate_and_concurrent_steps(replica, monkeypatch):
    async def scenario(db):
        guard = await session_headers(db)
        await db.users.update_one({"id": "a"}, {"$set": {"emergency_contact": {"name": "Test contact"}}})
        async with client() as api:
            results = await asyncio.gather(*[
                api.post("onboarding/" + step, json=STEPS[step], headers=guard)
                for step in ["agreements", "documents", "documents", "sin", "direct-deposit"]
            ])
            assert all(result.status_code == 201 for result in results)
            assert (await api.get("onboarding/status", headers=guard)).json()["completed"] == 5
            assert await db.wallet_documents.count_documents({"user_id": "a"}) == 1
            assert await db.onboarding.count_documents({"user_id": "a"}) == 1
            assert (await db.users.find_one({"id": "a"}))["onboarding_complete"]
            assert await db.onboarding.count_documents({"user_id": "b"}) == 0
    exercise(replica, monkeypatch, scenario)


def test_invalid_submissions_leave_no_steps(replica, monkeypatch):
    async def scenario(db):
        guard = await session_headers(db)
        async with client() as api:
            for step, invalid in [
                ("documents", {"expiry": "2030-02-30"}), ("sin", {"sin": "12345678"}),
                ("sin", {"sin": "123456789X"}), ("direct-deposit", {"transit": "five!"}),
                ("emergency-contact", {"phone": "   "}), ("agreements", {"signed": False}),
            ]:
                result = await api.post("onboarding/" + step, json={**STEPS[step], **invalid}, headers=guard)
                assert result.status_code in (400, 422)
                assert "12345678" not in result.text
            assert (await api.get("onboarding/status", headers=guard)).json()["completed"] == 0
            assert not await db.wallet_documents.find_one({})
            assert not await db.onboarding.find_one({})
    exercise(replica, monkeypatch, scenario)


def test_private_upload_visible_only_to_owner_and_permitted_manager(replica, monkeypatch, tmp_path):
    from unittest.mock import AsyncMock

    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setattr(server, "storage", server.ObjectStorage(tmp_path, False))
    scanner = AsyncMock()
    monkeypatch.setattr(server.malware_scanner, "scan", scanner)

    async def scenario(db):
        guard = await session_headers(db)
        manager = await session_headers(db, "b", manager=True)
        other = await session_headers(db, "c")
        contents = b"%PDF-1.7\n%%EOF"
        async with client() as api:
            upload = await api.post("uploads", files={"file": ("test.pdf", contents, "application/pdf")}, headers=guard)
            assert upload.status_code == 201
            scanner.assert_awaited_once_with("test.pdf", contents)
            url = upload.json()["url"]
            assert url.startswith("/api/files/attachments/")
            path = url.removeprefix("/api/")
            doc = {**STEPS["documents"], "attachment_url": url}
            assert (await api.post("onboarding/documents", json=doc, headers=other)).status_code == 403
            assert (await api.get(path, headers=manager)).status_code == 403
            assert (await api.post("onboarding/documents", json=doc, headers=guard)).status_code == 201
            detail = (await api.get("admin/guards/a", headers=manager)).json()
            assert detail["documents"][0]["attachment_url"] == url
            assert detail["documents"][0]["name"] == doc["name"]
            assert detail["onboarding"]["submitted_at"]["documents_uploaded"]
            assert (await api.get(path)).status_code == 401
            assert (await api.get(path, headers=other)).status_code == 403
            assert (await api.get(path, headers=guard)).content == contents
            assert (await api.get(path, headers=manager)).content == contents
            await db.users.update_one({"id": "b"}, {"$set": {"manager_permissions": ["payroll.manage"]}})
            assert (await api.get(path, headers=manager)).status_code == 403
    exercise(replica, monkeypatch, scenario)
