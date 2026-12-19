"""Run the guard flow over HTTP against a temporary loopback MongoDB replica."""
import asyncio
import os
from datetime import timedelta

import httpx
import pytest

import server
from test_schedule_mongo import exercise, replica  # noqa: F401

pytestmark = pytest.mark.skipif(os.getenv("DISPTCHR_SCHEDULE_TESTS") != "1", reason="Requires mongod")

TERMS = {"employment": "Test employment", "confidentiality": "Test confidentiality", "safety": "Test safety"}
DIGEST = server.agreements.content_digest(server.COMPANY["name"], TERMS)


async def publish(terms=TERMS, revision=0):
    return await server.publish_agreements(server.agreements.Publication(
        expected_revision=revision, confirmed=True, terms=terms,
    ), {"id": "test", "name": "Director"})


STEPS = {
    "documents": {"type": "security_licence", "name": "Test card", "number": "00001234", "expiry": "2030-04-30"},
    "sin": {"sin": "000 000 000"},
    "direct-deposit": {"institution": "001", "transit": "00234", "account": "0000123456"},
    "emergency-contact": {"name": "Example", "phone": "4165550100", "relation": "Sibling"},
    "agreements": {"signed": True, "revision": 1, "digest": DIGEST, "name": "a"},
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
        await publish()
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
        await publish()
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


def test_versioned_agreements_and_receipt_recovery(replica, monkeypatch):
    async def scenario(db):
        guard = await session_headers(db)
        manager = await session_headers(db, "b", manager=True)
        other = await session_headers(db, "c")
        path = "onboarding/agreements"
        payload = STEPS["agreements"]
        async with client() as api:
            assert (await api.get(path, headers=manager)).status_code == 403
            assert (await api.post("control/agreements", headers=manager, json={
                "terms": TERMS, "confirmed": True, "expected_revision": 0})).status_code in (401, 503)
            assert (await api.get(path, headers=guard)).json()["version"] is None
            assert (await api.post(path, headers=guard, json=payload)).status_code == 409
            await publish()
            copy = (await api.get(path, headers=guard)).json()
            assert copy["version"]["terms"] == TERMS and copy["version"]["digest"] == DIGEST
            assert "actor" not in copy["version"]
            for invalid, code in [({"signed": True}, 422), ({**payload, "name": "c"}, 422),
                                  ({**payload, "signed": False}, 400), ({**payload, "digest": "0" * 64}, 409)]:
                assert (await api.post(path, headers=guard, json=invalid)).status_code == code
            assert not await db.onboarding.find_one({})
            updated = {**TERMS, "safety": "Updated safety"}
            outcomes = await asyncio.gather(publish(updated, 1), publish(updated, 1), return_exceptions=True)
            assert sum(isinstance(r, server.HTTPException) and r.status_code == 409 for r in outcomes) == 1
            assert (await api.post(path, headers=guard, json=payload)).status_code == 409
            version = (await api.get(path, headers=guard)).json()["version"]
            valid = {**payload, "revision": 2, "digest": version["digest"]}
            results = await asyncio.gather(*(api.post(path, headers=guard, json=valid) for _ in range(2)))
            assert all(r.status_code == 201 for r in results)
            accepted = (await api.get(path, headers=guard)).json()
            assert accepted["receipt"]["revision"] == 2
            assert accepted["receipt"]["signed_by"] == "a"
            detail = (await api.get("admin/guards/a", headers=manager)).json()["onboarding"]
            assert detail["agreement_receipt"] == accepted["receipt"]
            assert detail["submitted_at"]["agreements_signed"] == accepted["receipt"]["signed_at"]
            await publish(None, 2)
            assert (await api.get(path, headers=other)).json()["version"] is None
            assert (await api.post(path, headers=other, json={**valid, "name": "c"})).status_code == 409
            assert (await api.post(path, headers=guard, json=valid)).status_code == 201
            assert (await api.get(path, headers=guard)).json() == accepted
            await db.onboarding.insert_one({"user_id": "c", "agreements_signed": True,
                                            "submitted_at": {"agreements_signed": "previous"}})
            await publish(TERMS, 3)
            legacy = (await api.get(path, headers=other)).json()
            assert legacy["legacy"] and not legacy["receipt"]
            assert (await api.post(path, headers=other, json={**payload, "revision": 4, "name": "c"})).status_code == 201
            assert (await db.onboarding.find_one({"user_id": "c"}))["legacy_agreement_at"] == "previous"
            assert (await api.get(path, headers=guard)).json() == accepted
            await db.agreement_versions.update_one({"_id": 2}, {"$set": {"terms.safety": "modified"}})
            assert (await api.get(path, headers=guard)).status_code == 503
    exercise(replica, monkeypatch, scenario)
