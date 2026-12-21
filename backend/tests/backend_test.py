"""Skyhawk Ops backend API tests"""
import os
import secrets
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor
import uuid
import base64
import hashlib
import hmac
import struct
import time
from datetime import datetime, timedelta, timezone
import pytest
import httpx
from pymongo import MongoClient

pytestmark = pytest.mark.skipif(
    os.environ.get("DISPTCHR_E2E_ENABLED") != "1",
    reason="External end-to-end suite requires an explicitly configured disposable environment",
)
BASE_URL = os.environ.get("DISPTCHR_E2E_BASE_URL", "")
GUARD_EMAIL = os.environ.get("DISPTCHR_E2E_GUARD_EMAIL", "")
GUARD_PASSWORD = os.environ.get("DISPTCHR_E2E_GUARD_PASSWORD", "")
ADMIN_EMAIL = os.environ.get("DISPTCHR_E2E_MANAGER_EMAIL", "")
ADMIN_PASSWORD = os.environ.get("DISPTCHR_E2E_MANAGER_PASSWORD", "")
ADMIN_MFA_CODE = os.environ.get("DISPTCHR_E2E_MANAGER_MFA_CODE", "")
ADMIN_MFA_SECRET = os.environ.get("DISPTCHR_E2E_MANAGER_MFA_SECRET", "")
ADMIN_RECOVERY_CODE = ""
ADMIN_SOS_RECOVERY_CODE = ""
ADMIN_MEDIA_RECOVERY_CODE = ""
SECOND_GUARD_EMAIL = ""
SECOND_GUARD_PASSWORD = ""
SWAP_SHIFT_ID = ""
REMOTE_STAGING = os.environ.get("DISPTCHR_E2E_REMOTE") == "1"
BOOTSTRAP_DISPOSABLE = REMOTE_STAGING or os.environ.get("DISPTCHR_E2E_BOOTSTRAP") == "1"
CONTROL_KEY = os.environ.get("CONTROL_PANEL_API_KEY", "")
E2E_ORIGIN = os.environ.get("DISPTCHR_E2E_ORIGIN", "http://127.0.0.1:5050")


def current_mfa_code():
    if ADMIN_MFA_CODE:
        return ADMIN_MFA_CODE
    if not ADMIN_MFA_SECRET:
        return ""
    normalized = ADMIN_MFA_SECRET.replace(" ", "").upper()
    key = base64.b32decode(normalized + "=" * ((8 - len(normalized) % 8) % 8))
    step = int(time.time()) // 30
    digest = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


@pytest.fixture(scope="session")
def session():
    def sign_request(request):
        if request.url.path.startswith("/api/control/") and "x-disptchr-signature" not in request.headers:
            request.headers.update(signed_control_headers(request.method, request.url.path, request.read()))

    s = httpx.Client(timeout=20.0, follow_redirects=False, event_hooks={"request": [sign_request]})
    s.headers.update({"Content-Type": "application/json"})
    if BOOTSTRAP_DISPOSABLE:
        s.headers.update({"Origin": E2E_ORIGIN})
    yield s
    s.close()


def expect(response, status_code):
    assert response.status_code == status_code, f"{response.request.method} {response.request.url}: {response.status_code} {response.text}"
    return response.json() if response.content else None


def signed_control_headers(method: str, path: str, body: bytes = b"", nonce: str | None = None):
    timestamp = str(int(time.time()))
    request_nonce = nonce or str(uuid.uuid4())
    actor_id = "github-e2e-signed"
    actor_name = "Signed%20E2E%20Request"
    body_digest = hashlib.sha256(body).hexdigest()
    canonical = "\n".join((method.upper(), path, timestamp, request_nonce, body_digest, actor_id, actor_name))
    return {
        "x-disptchr-control-key": CONTROL_KEY,
        "x-disptchr-actor-id": actor_id,
        "x-disptchr-actor-name": actor_name,
        "x-disptchr-timestamp": timestamp,
        "x-disptchr-nonce": request_nonce,
        "x-disptchr-body-sha256": body_digest,
        "x-disptchr-signature": hmac.new(CONTROL_KEY.encode(), canonical.encode(), hashlib.sha256).hexdigest(),
    }


def local_disposable_database():
    database_name = os.environ.get("DB_NAME", "")
    mongo_url = os.environ.get("MONGO_URL", "")
    assert urlsplit(BASE_URL).hostname in ("127.0.0.1", "localhost", "::1")
    assert urlsplit(mongo_url).hostname in ("127.0.0.1", "localhost", "::1")
    assert database_name.startswith("disptchr_e2e_"), "Disposable E2E database must use the disptchr_e2e_ prefix"
    assert mongo_url, "Disposable E2E bootstrap requires MONGO_URL"
    cleanup_client = MongoClient(mongo_url, serverSelectionTimeoutMS=5000)
    database = cleanup_client[database_name]
    non_empty_collections = [
        name for name in database.list_collection_names()
        if database[name].count_documents({}, limit=1)
    ]
    assert not non_empty_collections, (
        f"Disposable E2E database must start empty; data exists in {', '.join(non_empty_collections)}"
    )
    return cleanup_client, database_name


@pytest.fixture(scope="session", autouse=True)
def bootstrap_disposable_environment(session):
    """Use the control API for setup. Never grant the remote runner database privileges."""
    if not BOOTSTRAP_DISPOSABLE:
        pytest.fail("Use a disposable local or staging deployment for the mutating API suite")
    assert BASE_URL and CONTROL_KEY, "Disposable E2E bootstrap requires its API URL and control key"
    if REMOTE_STAGING:
        target = urlsplit(BASE_URL)
        assert target.scheme == "https" and target.hostname and not target.username
        assert not target.path and not target.query and not target.fragment
        assert E2E_ORIGIN == BASE_URL, "Use the same HTTPS origin as the Manager Portal"
    else:
        cleanup_client, database_name = local_disposable_database()
    if REMOTE_STAGING or os.getenv("DISPTCHR_DISPOSABLE_STAGING") == "1":
        check = expect(session.get(f"{BASE_URL}/api/control/disposable-check"), 200)
        assert check.get("disposable") is True

    global GUARD_EMAIL, GUARD_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_MFA_SECRET
    global ADMIN_RECOVERY_CODE, ADMIN_SOS_RECOVERY_CODE, SECOND_GUARD_EMAIL, SECOND_GUARD_PASSWORD, SWAP_SHIFT_ID
    global ADMIN_MEDIA_RECOVERY_CODE
    GUARD_EMAIL = "guard.e2e@example.com"
    ADMIN_EMAIL = "manager.e2e@example.com"
    SECOND_GUARD_EMAIL = "guard.cover.e2e@example.com"
    GUARD_PASSWORD, ADMIN_PASSWORD, SECOND_GUARD_PASSWORD = [
        "E2e!" + secrets.token_urlsafe(24) for _ in range(3)
    ]
    permission_catalog = expect(session.get(f"{BASE_URL}/api/control/managers"), 200)["permission_catalog"]
    manager = expect(session.post(
        f"{BASE_URL}/api/control/managers",
        json={
            "email": ADMIN_EMAIL,
            "password": ADMIN_PASSWORD,
            "full_name": "E2E Manager",
            "status": "active",
            "permissions": [item["key"] for item in permission_catalog],
        },
    ), 201)
    ADMIN_MFA_SECRET = manager["mfa_setup"]["secret"]
    if REMOTE_STAGING or os.getenv("DISPTCHR_DISPOSABLE_STAGING") == "1":
        expect(session.get(f"{BASE_URL}/api/control/disposable-check"), 409)
    ADMIN_RECOVERY_CODE = manager["mfa_setup"]["recovery_codes"][1]
    ADMIN_SOS_RECOVERY_CODE = manager["mfa_setup"]["recovery_codes"][2]
    ADMIN_MEDIA_RECOVERY_CODE = manager["mfa_setup"]["recovery_codes"][3]

    # Use a one-time recovery code for setup so the TOTP remains unused for the login test.
    expect(session.post(
        f"{BASE_URL}/api/auth/manager-login",
        json={
            "email": ADMIN_EMAIL,
            "password": ADMIN_PASSWORD,
            "mfa_code": manager["mfa_setup"]["recovery_codes"][0],
        },
    ), 200)

    expiry = (datetime.now(timezone.utc) + timedelta(days=365)).date().isoformat()
    guard = expect(session.post(
        f"{BASE_URL}/api/admin/guards",
        json={
            "email": GUARD_EMAIL,
            "password": GUARD_PASSWORD,
            "full_name": "E2E Guard",
            "phone": "+14165550100",
            "employee_number": "E2E-GUARD-001",
            "licence_number": "E2E-LIC-001",
            "licence_expiry": expiry,
            "certifications": ["First Aid"],
        },
    ), 201)

    second_guard = expect(session.post(
        f"{BASE_URL}/api/control/employees",
        json={
            "email": SECOND_GUARD_EMAIL,
            "password": SECOND_GUARD_PASSWORD,
            "full_name": "E2E Cover Guard",
            "phone": "+14165550102",
            "employee_number": "E2E-GUARD-002",
            "licence_number": "E2E-LIC-002",
            "licence_expiry": expiry,
            "employment_status": "Security Guard",
            "status": "active",
        },
    ), 201)
    assert any(item["id"] == second_guard["id"] for item in expect(
        session.get(f"{BASE_URL}/api/control/employees"), 200
    )["employees"])
    detail_url = f"{BASE_URL}/api/control/employees/{second_guard['id']}"
    expect(httpx.get(detail_url), 401)
    assert expect(session.get(detail_url), 200) == second_guard
    expect(session.get(f"{BASE_URL}/api/control/employees/{manager['id']}"), 404)
    directory = f"{BASE_URL}/api/control/employees/directory"
    expect(httpx.post(directory, json={}), 401)
    expect(session.post(directory, json={"size": 101}), 422)
    first, last = [
        expect(session.post(directory, json={"query": "e2e-guard-", "page": n, "size": 1}), 200)
        for n in (1, 2)
    ]
    assert first["has_more"] and not last["has_more"]
    assert {first["employees"][0]["id"], last["employees"][0]["id"]} == {guard["id"], second_guard["id"]}
    assert expect(session.post(directory, json={"query": ".*"}), 200)["employees"] == []
    assert expect(session.post(directory, json={"query": "E2E-LIC-002"}), 200)["employees"] == [second_guard]
    assert expect(session.post(directory, json={"query": ADMIN_EMAIL}), 200)["employees"] == []
    expect(session.patch(detail_url, json={"status": "disabled"}), 422)
    revision = second_guard["access_revision"]
    disabled = expect(session.patch(detail_url, json={"status": "disabled", "expected_revision": revision}), 200)
    expect(session.patch(detail_url, json={"status": "active", "expected_revision": revision}), 409)
    enabled = expect(session.patch(detail_url, json={
        "status": "active", "expected_revision": disabled["access_revision"],
    }), 200)
    expect(session.post(
        f"{detail_url}/reset-password",
        json={"new_password": SECOND_GUARD_PASSWORD, "expected_revision": enabled["access_revision"]},
    ), 200)
    site = expect(session.post(
        f"{BASE_URL}/api/control/sites",
        json={
            "name": "E2E Test Site",
            "address": "100 Test Street, Toronto, ON",
            "place_id": "ChIJ-e2e-test-site",
            "province": "ON",
            "postal_code": "M5V 1A1",
            "country": "CA",
            "latitude": 43.6467,
            "longitude": -79.3785,
            "supervisor": "E2E Supervisor",
            "supervisor_phone": "+14165550101",
            "instructions": "Disposable automated test assignment.",
            "geofence_radius_m": 200,
            "assignment_scope": "selected",
            "manager_ids": [manager["id"]],
            "active": True,
        },
    ), 201)
    project = expect(session.post(
        f"{BASE_URL}/api/control/projects",
        json={
            "site_id": site["id"],
            "name": "E2E Main Gate",
            "code": "E2E-GATE",
            "assignment_type": "one_time",
            "status": "active",
            "start_date": datetime.now(timezone.utc).date().isoformat(),
            "end_date": (datetime.now(timezone.utc) + timedelta(days=3)).date().isoformat(),
            "location_name": "E2E Event Gate",
            "address": "100 Test Street, Toronto, ON",
            "city": "Toronto",
            "place_id": "ChIJ-e2e-test-assignment",
            "province": "ON",
            "postal_code": "M5V 1A1",
            "country": "CA",
            "latitude": 43.6467,
            "longitude": -79.3785,
            "geofence_radius_m": 200,
            "instructions": "Disposable automated project.",
            "assignment_scope": "selected",
            "manager_ids": [manager["id"]],
            "active": True,
        },
    ), 201)

    now = datetime.now(timezone.utc)
    expect(session.post(
        f"{BASE_URL}/api/admin/shifts",
        json={
            "user_id": guard["id"],
            "site_id": site["id"],
            "project_id": project["id"],
            "start": (now - timedelta(minutes=30)).isoformat(),
            "end": (now + timedelta(hours=7, minutes=30)).isoformat(),
            "role": "Security Guard",
            "pay_rate": 25.0,
        },
    ), 201)
    swap_shift = expect(session.post(
        f"{BASE_URL}/api/admin/shifts",
        json={
            "user_id": guard["id"],
            "site_id": site["id"],
            "project_id": project["id"],
            "start": (now + timedelta(days=2)).isoformat(),
            "end": (now + timedelta(days=2, hours=8)).isoformat(),
            "role": "Swap Coverage",
            "pay_rate": 25.0,
        },
    ), 201)
    SWAP_SHIFT_ID = swap_shift["id"]
    expect(session.post(
        f"{BASE_URL}/api/admin/open-shifts",
        json={
            "site_id": site["id"],
            "project_id": project["id"],
            "start": (now + timedelta(days=1)).isoformat(),
            "end": (now + timedelta(days=1, hours=8)).isoformat(),
            "role": "Patrol",
            "pay_rate": 26.0,
            "spots_available": 1,
        },
    ), 201)
    expect(session.post(
        f"{BASE_URL}/api/admin/announcements",
        json={"title": "E2E Announcement", "body": "Disposable automated announcement.", "severity": "info"},
    ), 201)
    expect(session.post(
        f"{BASE_URL}/api/admin/payroll",
        json={
            "user_id": guard["id"],
            "period_start": (now - timedelta(days=14)).date().isoformat(),
            "period_end": now.date().isoformat(),
            "pay_date": (now + timedelta(days=2)).date().isoformat(),
            "hours_worked": 40,
            "hourly_rate": 25,
            "status": "submitted",
        },
    ), 201)

    # Do not leak the manager's secure session cookie into guard or anonymous tests.
    session.cookies.clear()
    guard_login = expect(session.post(
        f"{BASE_URL}/api/auth/login",
        json={"email": GUARD_EMAIL, "password": GUARD_PASSWORD},
    ), 200)
    expect(session.post(
        f"{BASE_URL}/api/wallet/documents",
        headers={"Authorization": f"Bearer {guard_login['access_token']}"},
        json={"type": "security_licence", "name": "Ontario Security Licence", "number": "E2E-LIC-001", "expiry": expiry},
    ), 201)

    yield site["id"], project["id"]
    if not REMOTE_STAGING:
        # GitHub's ephemeral MongoDB service is destroyed after the recovery drill.
        if not (os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("DISPTCHR_CI_RESTORE") == "1"):
            cleanup_client.drop_database(database_name)
        cleanup_client.close()


@pytest.fixture(scope="session")
def guard_token(session, bootstrap_disposable_environment):
    r = session.post(f"{BASE_URL}/api/auth/login", json={"email": GUARD_EMAIL, "password": GUARD_PASSWORD})
    assert r.status_code == 200, f"login failed: {r.status_code} {r.text}"
    data = r.json()
    assert "access_token" in data and "user" in data
    return data["access_token"]


@pytest.fixture(scope="session")
def guard_headers(guard_token):
    return {"Authorization": f"Bearer {guard_token}", "Content-Type": "application/json"}


# ---- health ----
def test_root(session):
    r = session.get(f"{BASE_URL}/api/")
    assert r.status_code == 200
    assert r.json().get("status") == "online"


def test_signed_control_request_rejects_replay(session):
    path = "/api/control/health"
    headers = signed_control_headers("GET", path)
    health = expect(session.get(f"{BASE_URL}{path}", headers=headers), 200)
    company = session.get(f"{BASE_URL}/api/organization")
    assert "no-store" in company.headers["cache-control"]
    assert expect(company, 200) == health["organization"]
    assert set(health["organization"]) == {"name", "display", "monogram"}
    expect(session.get(f"{BASE_URL}{path}", headers=headers), 401)


def test_signed_assignment_uploads(session, bootstrap_disposable_environment):
    for owner_type, owner_id, content_type, content in (
        ("site", bootstrap_disposable_environment[0], "application/pdf", b"%PDF-1.7\n%%EOF"),
        ("project", bootstrap_disposable_environment[1], "image/png", b"\x89PNG\r\n\x1a\nphoto"),
    ):
        path = "/api/control/attachments"
        request = httpx.Request("POST", BASE_URL + path, data={"owner_type": owner_type, "owner_id": owner_id},
                                files={"file": ("attachment", content, content_type)})
        body = request.read()
        headers = {**signed_control_headers("POST", path, body), "Content-Type": request.headers["Content-Type"]}
        expect(session.post(BASE_URL + path, headers=headers, content=body + b"x"), 401)
        uploaded = expect(session.post(BASE_URL + path, headers=headers, content=body), 201)
        assert "storage_key" not in uploaded and uploaded["owner_id"] == owner_id
        response = session.get(f"{BASE_URL}{path}/{uploaded['id']}")
        assert response.status_code == 200 and response.content == content
        assert response.headers["content-type"] == content_type


# ---- auth ----
class TestAuth:
    def test_login_guard(self, session):
        r = session.post(f"{BASE_URL}/api/auth/login", json={"email": GUARD_EMAIL, "password": GUARD_PASSWORD})
        assert r.status_code == 200
        d = r.json()
        assert d["token_type"] == "bearer"
        assert d["user"]["email"] == GUARD_EMAIL
        assert d["user"]["role"] == "employee"
        assert "hashed_password" not in d["user"]

    def test_login_admin(self, session):
        try:
            r = session.post(f"{BASE_URL}/api/auth/manager-login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD, "mfa_code": current_mfa_code()})
            assert r.status_code == 200
            assert r.json()["user"]["role"] == "admin"
            assert "access_token" not in r.json()
        finally:
            session.cookies.clear()

    def test_device_session_rotation_and_logout(self, session):
        auth = expect(session.post(f"{BASE_URL}/api/auth/login",
                                   json={"email": GUARD_EMAIL, "password": GUARD_PASSWORD}), 200)
        headers = {"Authorization": f"Bearer {auth['access_token']}"}
        device = {"device_token": f"ExpoPushToken[{uuid.uuid4().hex}]", "platform": "ios"}
        path = f"{BASE_URL}/api/register-push"
        expect(session.post(path, json={**device, "user_id": "someone-else"}, headers=headers), 403)
        expect(session.post(path, json={**device, "user_id": auth["user"]["id"]}, headers=headers), 201)
        rotated = expect(session.post(f"{BASE_URL}/api/auth/refresh",
                                      json={"refresh_token": auth["refresh_token"]}), 200)
        fresh = {"Authorization": f"Bearer {rotated['access_token']}"}
        expect(session.delete(path, headers=fresh), 204)
        expect(session.post(path, json=device, headers=fresh), 201)
        contents = b"%PDF-1.4\nprivate test\n%%EOF"
        with httpx.Client(timeout=20.0) as uploads:
            upload = expect(uploads.post(f"{BASE_URL}/api/uploads", headers=fresh,
                                        files={"file": ("test.pdf", contents, "application/pdf")}), 201)
        ticket = expect(session.get(BASE_URL + upload["url"] + "/access", headers=fresh), 200)
        assert session.get(BASE_URL + ticket["url"]).content == contents
        expect(session.post(f"{BASE_URL}/api/auth/logout-native",
                            json={"refresh_token": rotated["refresh_token"]}), 204)
        assert session.get(BASE_URL + ticket["url"]).status_code == 401
        expect(session.get(f"{BASE_URL}/api/auth/me", headers=fresh), 401)
        expect(session.post(path, json=device, headers=headers), 401)

    def test_login_wrong_password(self, session):
        r = session.post(f"{BASE_URL}/api/auth/login", json={"email": GUARD_EMAIL, "password": "wrong"})
        assert r.status_code == 401

    def test_public_registration_is_closed(self, session):
        email = f"TEST_{uuid.uuid4().hex[:8]}@skyhawk.com"
        payload = {"email": email, "password": "A-long-test-password-123", "full_name": "TEST User", "phone": "+1 000"}
        r = session.post(f"{BASE_URL}/api/auth/register", json=payload)
        assert r.status_code == 403, r.text

    def test_me_requires_auth(self, session):
        r = session.get(f"{BASE_URL}/api/auth/me")
        assert r.status_code in (401, 403)

    def test_me_ok(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/auth/me", headers=guard_headers)
        assert r.status_code == 200
        assert r.json()["email"] == GUARD_EMAIL

    def test_dashboard_requires_auth(self, session):
        r = session.get(f"{BASE_URL}/api/dashboard")
        assert r.status_code in (401, 403)


# ---- dashboard ----
class TestDashboard:
    def test_dashboard(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/dashboard", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        for k in ("today_shift", "next_shift", "unread_announcements", "latest_payroll", "emergency_contacts"):
            assert k in d
        assert isinstance(d["unread_announcements"], int)


# ---- schedule ----
class TestSchedule:
    def test_schedule_week(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/schedule?range=week", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        assert "shifts" in d and isinstance(d["shifts"], list)
        if d["shifts"]:
            s = d["shifts"][0]
            assert "site" in s and s["site"] is not None
            assert "name" in s["site"]

    def test_shift_detail_and_ack(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/schedule?range=week", headers=guard_headers)
        shifts = r.json()["shifts"]
        if not shifts:
            pytest.fail("Disposable setup did not provide a shift")
        sid = next(s["id"] for s in shifts if s["status"] == "scheduled")
        r = session.get(f"{BASE_URL}/api/shifts/{sid}", headers=guard_headers)
        assert r.status_code == 200
        assert r.json()["id"] == sid
        url = f"{BASE_URL}/api/shifts/{sid}/acknowledge-instructions"
        revision = r.json()["instructions_revision"]
        assert session.post(url, headers=guard_headers).status_code == 422
        assert session.post(url, headers=guard_headers, json={"expected_revision": revision + 1}).status_code == 409
        body = {"expected_revision": revision}
        r2 = session.post(url, headers=guard_headers, json=body)
        assert r2.json() == session.post(url, headers=guard_headers, json=body).json()
        assert r2.status_code == 200
        assert r2.json()["acknowledged"] is True
        r3 = session.get(f"{BASE_URL}/api/shifts/{sid}", headers=guard_headers)
        assert r3.json()["instructions_acknowledged"] is True

    def test_shift_not_found(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/shifts/does-not-exist", headers=guard_headers)
        assert r.status_code == 404


# ---- open shifts ----
class TestOpenShifts:
    def test_list_and_claim_cycle(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/open-shifts", headers=guard_headers)
        assert r.status_code == 200
        shifts = r.json()["shifts"]
        assert isinstance(shifts, list) and len(shifts) > 0
        assert "already_claimed" in shifts[0] and "on_waitlist" in shifts[0]
        assert "site" in shifts[0]

        # find unclaimed
        target = next((s for s in shifts if not s["already_claimed"] and s["spots_available"] > s["claimed_count"]), None)
        assert target, "no available open shift"
        sid = target["id"]
        r2 = session.post(f"{BASE_URL}/api/open-shifts/{sid}/claim", headers=guard_headers, json={"action": "claim"})
        assert r2.status_code == 200
        body = r2.json()
        assert body["status"] == "claimed"
        # verify appears in schedule as claimed_from_open
        r3 = session.get(f"{BASE_URL}/api/my-claims", headers=guard_headers)
        assert r3.status_code == 200
        assert any(claim["claimed_from_open"] == sid for claim in r3.json()["claims"])
        covering_guard = expect(session.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": SECOND_GUARD_EMAIL, "password": SECOND_GUARD_PASSWORD},
        ), 200)
        covering_headers = {"Authorization": f"Bearer {covering_guard['access_token']}"}
        waitlisted = expect(session.post(
            f"{BASE_URL}/api/open-shifts/{sid}/claim", headers=covering_headers, json={"action": "join_waitlist"},
        ), 200)
        assert waitlisted["status"] == "waitlisted"
        for headers, is_owner in [(guard_headers, True), (covering_headers, False)]:
            listings = expect(session.get(f"{BASE_URL}/api/open-shifts", headers=headers), 200)
            listing = next(item for item in listings["shifts"] if item["id"] == sid)
            assert listing["claimed_count"] == 1
            assert "claimed_by" not in listing and "waitlist" not in listing
            assert listing["assigned_shift_id"] == (body["shift_id"] if is_owner else None)
            assert listing["can_cancel"] is is_owner
            assert listing["on_waitlist"] is not is_owner
            if is_owner:
                assert listing["assignment"]["id"] == body["shift_id"]
                assert "waitlist_position" not in listing
            else:
                assert listing["waitlist_position"] == 1 and "assignment" not in listing
            for record in [listing["site"], listing["project"]]:
                assert not {"instructions", "manager_ids", "supervisor_phone", "contact_phone"} & record.keys()
        # duplicate claim should fail
        r4 = session.post(f"{BASE_URL}/api/open-shifts/{sid}/claim", headers=guard_headers, json={"action": "claim"})
        assert r4.status_code == 400
        # Cancelling the claimed slot atomically promotes the waiting guard.
        cancel_url = f"{BASE_URL}/api/open-shifts/{sid}/cancel-claim"
        assert session.post(cancel_url, headers=guard_headers).status_code == 409
        r5 = session.post(cancel_url, headers=guard_headers, json={
            "action": "cancel_claim", "assignment_id": body["shift_id"], "expected_revision": 0})
        assert r5.status_code == 200
        assert r5.json()["status"] == "cancelled"
        promoted = expect(session.get(f"{BASE_URL}/api/my-claims", headers=covering_headers), 200)
        assignment = next(item for item in promoted["claims"] if item["claimed_from_open"] == sid)
        assert session.post(cancel_url, headers=covering_headers, json={"action": "leave_waitlist"}).status_code == 409
        cancel = {"action": "cancel_claim", "assignment_id": assignment["id"], "expected_revision": 0}
        expect(session.post(cancel_url, headers=covering_headers, json=cancel), 200)
        assert session.post(cancel_url, headers=covering_headers, json=cancel).status_code == 404


# ---- shift swaps ----
class TestShiftSwaps:
    def test_request_volunteer_and_manager_approval(self, session, guard_headers, bootstrap_disposable_environment):
        created = expect(session.post(
            f"{BASE_URL}/api/shifts/{SWAP_SHIFT_ID}/request-swap",
            headers=guard_headers,
            json={"reason": "Disposable end-to-end coverage request."},
        ), 201)
        assert created["status"] == "open"
        assert created["reason"] == "Disposable end-to-end coverage request."

        duplicate = session.post(
            f"{BASE_URL}/api/shifts/{SWAP_SHIFT_ID}/request-swap",
            headers=guard_headers,
            json={"reason": "Duplicate request must be rejected."},
        )
        assert duplicate.status_code == 400

        own = expect(session.get(f"{BASE_URL}/api/shift-swaps", headers=guard_headers), 200)
        assert any(item["id"] == created["id"] and item["status"] == "open" for item in own["own"])

        covering_guard = expect(session.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": SECOND_GUARD_EMAIL, "password": SECOND_GUARD_PASSWORD},
        ), 200)
        covering_headers = {"Authorization": f"Bearer {covering_guard['access_token']}"}
        marketplace = expect(session.get(f"{BASE_URL}/api/shift-swaps", headers=covering_headers), 200)
        listing = next(item for item in marketplace["marketplace"] if item["id"] == created["id"])
        assert not {"reason", "requester_id", "requester_name", "shift_id", "manager_note"} & set(listing)
        expect(session.post(
            f"{BASE_URL}/api/shift-swaps/{created['id']}/volunteer",
            headers=covering_headers,
        ), 200)

        manager_headers = {"Content-Type": "application/json", "Origin": E2E_ORIGIN}
        with httpx.Client(timeout=20.0, headers=manager_headers) as manager_session:
            expect(manager_session.post(
                f"{BASE_URL}/api/auth/manager-login",
                json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD, "mfa_code": ADMIN_RECOVERY_CODE},
            ), 200)
            options = expect(manager_session.get(f"{BASE_URL}/api/admin/scheduling/options"), 200)
            assert options["guards"] and options["sites"]
            for key, record_id in zip(("sites", "projects"), bootstrap_disposable_environment):
                location = next(item for item in options[key] if item["id"] == record_id)
                assert (location["latitude"], location["longitude"]) == (43.6467, -79.3785)
                assert not {"manager_ids", "instructions", "contact_phone", "supervisor_phone"} & location.keys()
            assert "hashed_password" not in options["guards"][0]
            assert expect(manager_session.get(f"{BASE_URL}/api/admin/payroll/guards"), 200)["guards"]
            assert expect(manager_session.get(f"{BASE_URL}/api/admin/announcements/sites"), 200)["sites"]
            open_shifts = expect(manager_session.get(f"{BASE_URL}/api/admin/open-shifts"), 200)
            assert "shifts" in open_shifts
            assert open_shifts["shifts"][0]["spots_available"] == 1
            payroll_periods = expect(manager_session.get(f"{BASE_URL}/api/admin/payroll"), 200)["periods"]
            payroll_record = payroll_periods[0]
            payroll_url = f"{BASE_URL}/api/admin/payroll/{payroll_record['id']}"
            recalculated = expect(manager_session.put(
                payroll_url,
                json={
                    "expected_revision": payroll_record["revision"],
                    "hours_regular": 40,
                    "hours_overtime": 2,
                    "pay_rate": 30,
                    "deductions": [{"label": "Authorized deduction", "amount": 100}],
                    "status": "approved",
                    "comments": [{"text": "Verified by the E2E manager."}],
                },
            ), 200)
            assert recalculated["gross"] == 1290
            assert recalculated["total_deductions"] == 100
            assert recalculated["net"] == 1190
            assert recalculated["comments"][0]["author"] == "E2E Manager"
            assert recalculated["pay_stub_url"] is None
            expect(manager_session.put(payroll_url, json={"expected_revision": 0, "status": "released"}), 409)
            expect(manager_session.put(payroll_url, json={"expected_revision": 1, "pay_rate": 35}), 409)
            published = expect(manager_session.put(
                payroll_url, json={"expected_revision": 1, "status": "released"},
            ), 200)
            assert published["pay_stub_url"] and published["revision"] == 2
            pdf = session.get(BASE_URL + published["pay_stub_url"], headers=guard_headers)
            assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
            expect(session.get(BASE_URL + published["pay_stub_url"], headers=covering_headers), 403)
            summary = expect(session.get(
                f"{BASE_URL}/api/payroll/{published['id']}/stub", headers=guard_headers,
            ), 200)
            assert "comments" not in summary and "history" not in summary and "notes" not in summary
            assert summary["net"] == 1190 and summary["hourly_rate"] == 30 and summary["tax_withheld"] == 0
            expect(manager_session.delete(payroll_url + "?expected_revision=2"), 409)
            tampered = manager_session.put(
                f"{BASE_URL}/api/admin/payroll/{payroll_record['id']}",
                json={"expected_revision": 2, "comments": [{"text": "Altered historical comment."}]},
            )
            assert tampered.status_code == 409
            duplicate_payroll = manager_session.post(
                f"{BASE_URL}/api/admin/payroll",
                json={
                    "user_id": payroll_record["user_id"],
                    "period_start": payroll_record["period_start"],
                    "period_end": payroll_record["period_end"],
                    "hours_regular": 1,
                    "pay_rate": 30,
                },
            )
            assert duplicate_payroll.status_code == 409
            separate = expect(manager_session.post(f"{BASE_URL}/api/admin/payroll", json={
                "user_id": published["user_id"], "period_start": published["period_end"],
                "period_end": published["period_end"], "hours_regular": 1, "pay_rate": 30,
            }), 201)
            separate_url = f"{BASE_URL}/api/admin/payroll/{separate['id']}"
            decision = {"expected_revision": 0, "status": "approved"}
            expect(manager_session.put(separate_url, json=decision), 409)
            reason = "Separate training shift after regular duty"
            decision["overlap_review"] = {"reason": reason, "periods": [
                {"id": published["id"], "revision": published["revision"]}]}
            reviewed = expect(manager_session.put(separate_url, json=decision), 200)
            assert reviewed["history"][-1]["overlap_review"]["reason"] == reason
            guard_copy = expect(session.get(
                f"{BASE_URL}/api/payroll/{separate['id']}/stub", headers=guard_headers,
            ), 200)
            assert guard_copy["gross"] == 30 and "history" not in guard_copy and reason not in str(guard_copy)
            expect(manager_session.put(separate_url, json={
                "expected_revision": reviewed["revision"], "status": "cancelled",
            }), 200)
            awaiting = expect(manager_session.get(f"{BASE_URL}/api/admin/shift-swaps?status=accepted"), 200)
            offered = next(item for item in awaiting["swaps"] if item["id"] == created["id"])
            assert offered["reason"] == created["reason"] and offered["offer_id"]
            assert manager_session.get(f"{BASE_URL}/api/shift-swaps?view=market").status_code == 403
            assert manager_session.get(f"{BASE_URL}/api/shift-swaps?view=offers").status_code == 403
            offers = expect(session.get(f"{BASE_URL}/api/shift-swaps?view=offers", headers=covering_headers), 200)
            volunteer = next(item for item in offers["swaps"] if item["id"] == created["id"])
            assert volunteer["offer_id"] == offered["offer_id"] and "reason" not in volunteer
            expect(manager_session.post(
                f"{BASE_URL}/api/admin/shift-swaps/{created['id']}/decision",
                json={"action": "approve", "reason": "Coverage verified by the E2E manager.",
                      "offer_id": offered["offer_id"]},
            ), 200)
            approved = expect(manager_session.get(f"{BASE_URL}/api/admin/shift-swaps?status=approved"), 200)
            completed = next(item for item in approved["swaps"] if item["id"] == created["id"])
            assert completed["manager_note"] == "Coverage verified by the E2E manager."
            offers = expect(session.get(f"{BASE_URL}/api/shift-swaps?view=offers", headers=covering_headers), 200)
            volunteer = next(item for item in offers["swaps"] if item["id"] == created["id"])
            assert volunteer["shared_note"] == completed["manager_note"] and "reason" not in volunteer

        expect(session.get(f"{BASE_URL}/api/shifts/{SWAP_SHIFT_ID}", headers=covering_headers), 200)
        assert session.get(f"{BASE_URL}/api/shifts/{SWAP_SHIFT_ID}", headers=guard_headers).status_code == 404


# ---- emergency SOS ----
class TestSos:
    def test_location_optional_manager_acknowledgement_and_resolution(self, session, guard_headers):
        partial_location = session.post(
            f"{BASE_URL}/api/sos",
            headers=guard_headers,
            json={"latitude": 43.65, "message": "This incomplete location must be rejected."},
        )
        assert partial_location.status_code == 422

        request = {"message": "Disposable end-to-end emergency alert.", "request_id": str(uuid.uuid4())}
        created = expect(session.post(f"{BASE_URL}/api/sos", headers=guard_headers, json=request), 201)
        assert "request_id" not in created
        retried = expect(session.post(f"{BASE_URL}/api/sos", headers=guard_headers, json=request), 201)
        assert retried == created
        assert session.post(f"{BASE_URL}/api/sos", headers=guard_headers,
                            json={**request, "message": "Different alert."}).status_code == 409
        inbox = expect(session.get(f"{BASE_URL}/api/notifications", headers=guard_headers), 200)
        assert sum(item.get("sos_alert_id") == created["id"] for item in inbox["notifications"]) == 1
        assert created["status"] == "active"
        assert created["location_available"] is False
        assert created["latitude"] is None
        assert created["longitude"] is None
        status_url = f"{BASE_URL}/api/sos/{created['id']}/status"
        pending = expect(session.get(status_url, headers=guard_headers), 200)
        expected_dispatch = "portal_only" if REMOTE_STAGING else "queued"
        assert created["dispatch"] == expected_dispatch
        assert pending["status"] == "active" and pending["dispatch"] == expected_dispatch
        assert "latitude" not in pending and "user_name" not in pending

        manager_headers = {"Content-Type": "application/json", "Origin": E2E_ORIGIN}
        with httpx.Client(timeout=20.0, headers=manager_headers) as manager_session:
            expect(manager_session.post(
                f"{BASE_URL}/api/auth/manager-login",
                json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD, "mfa_code": ADMIN_SOS_RECOVERY_CODE},
            ), 200)
            active = expect(manager_session.get(f"{BASE_URL}/api/sos/active"), 200)
            current = next(item for item in active["alerts"] if item["id"] == created["id"])
            assert current["created_at"]
            assert current["status"] == "active"
            assert manager_session.get(status_url).status_code == 404

            expect(manager_session.post(f"{BASE_URL}/api/sos/{created['id']}/acknowledge"), 200)
            acknowledged = expect(manager_session.get(f"{BASE_URL}/api/sos/active"), 200)
            current = next(item for item in acknowledged["alerts"] if item["id"] == created["id"])
            assert current["status"] == "acknowledged"
            assert current["acknowledged_at"]
            assert expect(session.get(status_url, headers=guard_headers), 200)["status"] == "acknowledged"

            expect(manager_session.post(f"{BASE_URL}/api/sos/{created['id']}/resolve"), 200)
            active_after_resolution = expect(manager_session.get(f"{BASE_URL}/api/sos/active"), 200)
            assert all(item["id"] != created["id"] for item in active_after_resolution["alerts"])
            history = expect(manager_session.get(f"{BASE_URL}/api/sos/history"), 200)
            resolved = next(item for item in history["alerts"] if item["id"] == created["id"])
            assert resolved["status"] == "resolved"
            assert resolved["resolved_at"]
            assert expect(session.get(status_url, headers=guard_headers), 200)["status"] == "resolved"


# ---- time clock ----
@pytest.fixture(scope="session")
def media_manager(bootstrap_disposable_environment):
    if not BOOTSTRAP_DISPOSABLE:
        yield None
        return
    with httpx.Client(timeout=20, headers={"Origin": E2E_ORIGIN}) as client:
        expect(client.post(f"{BASE_URL}/api/auth/manager-login", json={
            "email": ADMIN_EMAIL, "password": ADMIN_PASSWORD, "mfa_code": ADMIN_MEDIA_RECOVERY_CODE,
        }), 200)
        yield client


class TestTimeClock:
    def test_full_clock_cycle(self, session, guard_headers, media_manager):
        # Ensure clean state
        r = session.get(f"{BASE_URL}/api/timeclock/status", headers=guard_headers)
        assert r.status_code == 200
        if r.json().get("active"):
            pytest.fail("Use a dedicated test guard with no active attendance record")

        schedule = session.get(f"{BASE_URL}/api/schedule?range=week", headers=guard_headers)
        assert schedule.status_code == 200
        now = datetime.now(timezone.utc)
        eligible = next((shift for shift in schedule.json()["shifts"]
                         if shift.get("status") == "scheduled" and shift.get("site")
                         and datetime.fromisoformat(shift["start"].replace("Z", "+00:00")) - timedelta(hours=2) <= now
                         <= datetime.fromisoformat(shift["end"].replace("Z", "+00:00")) + timedelta(hours=4)), None)
        if not eligible:
            pytest.fail("Disposable setup did not provide a clockable shift")
        latitude = eligible["site"]["latitude"]
        longitude = eligible["site"]["longitude"]
        selfie = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 100).decode()

        # Clock in at the assigned site's configured geofence.
        def clock_in():
            return session.post(f"{BASE_URL}/api/timeclock/clock-in",
                                headers=guard_headers,
                                json={"shift_id": eligible["id"], "latitude": latitude, "longitude": longitude,
                                      "selfie_base64": selfie})

        if BOOTSTRAP_DISPOSABLE:
            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = [pool.submit(clock_in) for _ in range(2)]
                r1, duplicate = sorted((f.result() for f in responses), key=lambda r: r.status_code)
            assert duplicate.status_code in (400, 409)
        else:
            r1 = clock_in()
        assert r1.status_code == 200, r1.text
        d = r1.json()
        assert d["entry"]["clock_in"] is not None
        if BOOTSTRAP_DISPOSABLE:
            ping_url = f"{BASE_URL}/api/timeclock/location-ping"
            location = {"timeclock_id": d["entry"]["id"], "latitude": latitude, "longitude": longitude, "accuracy_m": 3}
            expect(session.post(ping_url, headers=guard_headers, json={**location, "latitude": 95}), 422)
            expect(session.post(ping_url, headers=guard_headers, json=location), 200)
            live_url = f"{BASE_URL}/api/ops/live-locations"
            expect(session.get(live_url, headers=guard_headers), 403)
            rows = expect(media_manager.get(live_url), 200)["guards"]
            point = next(row for row in rows if row["user_id"] == d["entry"]["user_id"])
            assert (point["last_lat"], point["last_lng"], point["accuracy_m"]) == (latitude, longitude, 3)
            assert point["last_ping_ts"] and not point["stale"]
            assert point["site"] is None and set(point["project"]) == {"id", "name"}
            assert point["project"]["id"] == eligible["project_id"]
            settings_url = f"{BASE_URL}/api/settings"
            saved = expect(session.put(settings_url, headers=guard_headers, json={"location_sharing": False}), 200)
            assert saved["location_sharing"] is False
            expect(session.post(ping_url, headers=guard_headers, json=location), 403)
            assert all(row["user_id"] != point["user_id"] for row in expect(media_manager.get(live_url), 200)["guards"])
            expect(session.put(settings_url, headers=guard_headers, json={"location_sharing": True}), 200)
            expect(session.post(ping_url, headers=guard_headers, json=location), 200)
        current_shift = expect(session.get(f"{BASE_URL}/api/shifts/{eligible['id']}", headers=guard_headers), 200)
        assert current_shift["status"] == "active"
        # duplicate clock-in
        r_dup = session.post(f"{BASE_URL}/api/timeclock/clock-in",
                             headers=guard_headers,
                             json={"shift_id": eligible["id"], "latitude": latitude, "longitude": longitude,
                                   "selfie_base64": selfie})
        assert r_dup.status_code == 400

        target = {"timeclock_id": d["entry"]["id"], "expected_revision": d["entry"]["revision"]}
        pause_url = f"{BASE_URL}/api/timeclock/break"
        out_url = f"{BASE_URL}/api/timeclock/clock-out"
        point = {"latitude": latitude, "longitude": longitude}
        expect(session.post(out_url, headers=guard_headers, json=point), 422)
        expect(session.post(pause_url, headers=guard_headers, json={"action": "start"}), 422)
        def change_break(action):
            result = expect(session.post(pause_url, headers=guard_headers, json={**target, "action": action}), 200)
            assert result["revision"] == target["expected_revision"] + 1
            target["expected_revision"] = result["revision"]
            return result["breaks"]

        stale = dict(target)
        assert len(change_break("start")) == 1
        assert change_break("end")[-1]["end"] is not None
        # A late start request must not start a second break, even when off break again.
        expect(session.post(pause_url, headers=guard_headers, json={**stale, "action": "start"}), 409)
        expect(session.post(out_url, headers=guard_headers, json={**point, **stale}), 409)
        rs = session.get(f"{BASE_URL}/api/timeclock/status", headers=guard_headers)
        assert rs.json()["active"]["revision"] == 2
        if media_manager:
            change_break("start")
        ro = session.post(out_url, headers=guard_headers, json={**target, **point, "selfie_base64": selfie})
        assert ro.status_code == 200
        assert "hours_worked" in ro.json()
        if media_manager:
            entries = expect(media_manager.get(f"{BASE_URL}/api/admin/timeclock"), 200)["entries"]
            row = next(item for item in entries if item["id"] == d["entry"]["id"])
            assert row["selfie_captures"] == ["clock-in", "clock-out"]
            assert "storage_key" not in str(row)
            assert row["breaks"][-1]["end"] == row["clock_out"]
            adjust_url = f"{BASE_URL}/api/admin/timeclock/{row['id']}"
            history_url = f"{BASE_URL}/api/timeclock/history"
            expect(session.get(history_url + "?limit=0", headers=guard_headers), 422)
            expect(media_manager.get(f"{BASE_URL}/api/admin/timeclock?limit=201"), 422)
            expect(media_manager.put(adjust_url, json={"notes": "Missing revision"}), 409)
            expect(media_manager.put(adjust_url, json={"expected_revision": row["revision"], "hours_worked": 6}), 422)
            adjustment = {"expected_revision": row["revision"], "notes": "Verified capture"}
            corrected = expect(media_manager.put(adjust_url, json=adjustment), 200)
            assert corrected["clock_in"] == row["clock_in"] and "storage_key" not in str(corrected)
            expect(media_manager.put(adjust_url, json=adjustment), 409)
            changes = expect(media_manager.get(adjust_url + "/adjustments"), 200)["changes"]
            assert changes[0]["reason"] == "Verified capture"
            personal = expect(session.get(history_url, params={"entry_id": row["id"]}, headers=guard_headers), 200)
            assert len(personal["entries"]) == 1 and personal["entries"][0]["id"] == row["id"]
            assert "notes" not in personal["entries"][0] and "storage_key" not in str(personal)
            edits = expect(session.get(history_url + "/" + row["id"] + "/adjustments", headers=guard_headers), 200)
            assert not edits["changes"]
            if BOOTSTRAP_DISPOSABLE:
                approve_url = f"{adjust_url}/approve"
                revision = {"expected_revision": corrected["revision"]}
                expect(session.post(approve_url, headers=guard_headers, json=revision), 403)
                expect(media_manager.post(approve_url, json={"expected_revision": row["revision"]}), 409)
                expect(media_manager.post(approve_url, json=revision), 200)
                expect(media_manager.post(approve_url, json=revision), 409)
                expect(media_manager.put(adjust_url, json={"hours_worked": 7}), 409)
                path = "/api/control/master-approvals/0"
                expect(media_manager.get(f"{BASE_URL}{path}"), 401)
                records = expect(session.get(f"{BASE_URL}{path}", headers=signed_control_headers("GET", path)), 200)
                approved = [item for item in records["rows"] if item["entry_id"] == row["id"]]
                assert len(approved) == 1 and approved[0]["hours"] == corrected["hours_worked"]
                assert "selfie" not in str(approved) and "clock_in_lat" not in approved[0]
            for capture in row["selfie_captures"]:
                url = f"{BASE_URL}/api/admin/timeclock/{row['id']}/selfies/{capture}"
                assert session.get(url, headers=guard_headers).status_code == 403
                response = media_manager.get(url)
                assert response.status_code == 200 and response.content == base64.b64decode(selfie)
                assert "no-store" in response.headers["cache-control"]

        completed = expect(session.get(f"{BASE_URL}/api/shifts/{eligible['id']}", headers=guard_headers), 200)
        assert completed["status"] == "completed"
        if BOOTSTRAP_DISPOSABLE:
            expect(session.post(ping_url, headers=guard_headers, json=location), 409)
            rows = expect(media_manager.get(live_url), 200)["guards"]
            assert not any(row["user_id"] == d["entry"]["user_id"] for row in rows)
        expect(session.post(out_url, headers=guard_headers, json={**point, **target}), 409)
        recovered = expect(session.get(f"{BASE_URL}/api/timeclock/status", headers=guard_headers,
                                       params={"timeclock_id": target["timeclock_id"]}), 200)
        assert recovered["active"] is None
        assert set(recovered["completed"]) == {"id", "clock_out", "hours_worked"}
        assert recovered["completed"]["id"] == target["timeclock_id"]


# ---- wallet ----
class TestWallet:
    def test_wallet(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/wallet", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        assert "documents" in d and isinstance(d["documents"], list) and len(d["documents"]) > 0
        assert d["employee"]["employee_number"]
        assert d["qr_payload"].count(".") == 2
        assert d["qr_expires_in_seconds"] == 300


# ---- community and private attachments ----
class TestCommunity:
    def test_attachment_ownership_edit_cleanup_and_delete(self, session, guard_headers):
        with httpx.Client(timeout=20.0) as upload_client:
            uploaded = expect(upload_client.post(
                f"{BASE_URL}/api/uploads",
                headers={"Authorization": guard_headers["Authorization"]},
                files={"file": ("evidence.png", b"\x89PNG\r\n\x1a\nE2E", "image/png")},
            ), 201)
        post = expect(session.post(
            f"{BASE_URL}/api/community/posts",
            headers=guard_headers,
            json={"body": "E2E community update", "attachments": [uploaded]},
        ), 201)
        assert post["attachments"][0]["url"] == uploaded["url"]

        covering_guard = expect(session.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": SECOND_GUARD_EMAIL, "password": SECOND_GUARD_PASSWORD},
        ), 200)
        stolen = session.post(
            f"{BASE_URL}/api/community/posts",
            headers={"Authorization": f"Bearer {covering_guard['access_token']}"},
            json={"body": "Must not reuse another guard's private upload", "attachments": [uploaded]},
        )
        assert stolen.status_code == 403

        edited = expect(session.put(
            f"{BASE_URL}/api/community/posts/{post['id']}",
            headers=guard_headers,
            json={"body": "E2E community update without attachment", "attachments": []},
        ), 200)
        assert edited["attachments"] == []
        removed_file = session.get(f"{BASE_URL}{uploaded['url']}", headers=guard_headers)
        assert removed_file.status_code == 404
        expect(session.delete(f"{BASE_URL}/api/community/posts/{post['id']}", headers=guard_headers), 200)


# ---- announcements ----
class TestAnnouncements:
    def test_list_and_ack(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/announcements", headers=guard_headers)
        assert r.status_code == 200
        items = r.json()["announcements"]
        assert isinstance(items, list) and len(items) > 0
        assert "read" in items[0] and "read_count" in items[0]

        unread = next((a for a in items if not a["read"]), None)
        if unread:
            aid = unread["id"]
            r2 = session.post(f"{BASE_URL}/api/announcements/{aid}/acknowledge", headers=guard_headers)
            assert r2.status_code == 200
            r3 = session.get(f"{BASE_URL}/api/announcements", headers=guard_headers)
            match = next(a for a in r3.json()["announcements"] if a["id"] == aid)
            assert match["read"] is True

    def test_ack_missing(self, session, guard_headers):
        r = session.post(f"{BASE_URL}/api/announcements/does-not-exist/acknowledge", headers=guard_headers)
        assert r.status_code == 404


# ---- incidents ----
class TestIncidents:
    def test_create_and_list(self, session, guard_headers, media_manager):
        payload = {
            "type": "incident",
            "request_id": str(uuid.uuid4()),
            "description": "TEST_incident description",
            "severity": "low",
            "photos": ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="],
            "attested": True,
        }
        r = session.post(f"{BASE_URL}/api/incidents", headers=guard_headers, json=payload)
        assert r.status_code == 200
        d = r.json()
        assert d["status"] == "submitted"
        duplicate = expect(session.post(f"{BASE_URL}/api/incidents", headers=guard_headers, json=payload), 200)
        assert duplicate == d
        assert "request_id" not in d and "request_digest" not in d
        expect(session.post(f"{BASE_URL}/api/incidents", headers=guard_headers,
                            json={**payload, "severity": "high"}), 409)
        # Private media metadata must not be in the response.
        assert "photos" not in d
        assert "photo_media" not in d
        assert "signature_base64" not in d
        assert d["photo_count"] == 1
        assert d["attestation"]["user_id"]

        r2 = session.get(f"{BASE_URL}/api/incidents", headers=guard_headers)
        assert r2.status_code == 200
        items = r2.json()["incidents"]
        found = next((i for i in items if i["id"] == d["id"]), None)
        assert found is not None
        assert "photos" not in found and "photo_media" not in found and "signature_base64" not in found
        if media_manager:
            results = expect(media_manager.get(f"{BASE_URL}/api/admin/incidents?status=submitted"), 200)
            report = next(item for item in results["incidents"] if item["id"] == d["id"])
            assert "storage_key" not in str(report) and "photo_media" not in report
            photo_id, = report["photo_ids"]
            url = f"{BASE_URL}/api/incidents/{d['id']}"
            expect(media_manager.get(f"{BASE_URL}/api/admin/incidents?limit=201"), 422)
            expect(session.get(f"{BASE_URL}/api/incidents?limit=0", headers=guard_headers), 422)
            assert "description" not in report and "review_notes" not in report
            opened = expect(media_manager.get(url), 200)
            assert opened["description"] == d["description"]
            assert all(set(person) <= {"id", "full_name"} for person in opened["reviewers"])
            photo_url = f"{url}/photos/{photo_id}"
            assert session.get(photo_url).status_code == 401
            second_guard = expect(session.post(f"{BASE_URL}/api/auth/login", json={
                "email": SECOND_GUARD_EMAIL, "password": SECOND_GUARD_PASSWORD,
            }), 200)
            assert session.get(photo_url, headers={
                "Authorization": f"Bearer {second_guard['access_token']}",
            }).status_code == 404
            image = media_manager.get(photo_url)
            assert image.status_code == 200 and image.content == base64.b64decode(payload["photos"][0])
            assert "no-store" in image.headers["cache-control"]
            assert image.headers["content-type"] == "image/png"
            review = {"status": "under_review", "note": "Follow up tomorrow", "expected_revision": 0}
            expect(media_manager.patch(f"{url}/status", json=review), 200)
            expect(media_manager.patch(f"{url}/status", json=review), 409)
            legacy = f"{BASE_URL}/api/admin/incidents/{d['id']}"
            expect(media_manager.put(legacy, json={"status": "invalid", "expected_revision": 1}), 400)
            expect(media_manager.put(legacy, json={"status": "closed", "expected_revision": 1, "notes": "Internal only"}), 200)
            detail = expect(session.get(url, headers=guard_headers), 200)
            assert "Internal only" not in str(detail)
            assert [event["status"] for event in detail["audit_trail"]] == ["under_review", "closed"]
            assert detail["audit_trail"][0]["note"] == review["note"]
            dashboard = expect(media_manager.get(f"{BASE_URL}/api/admin/dashboard"), 200)
            assert "description" not in str(dashboard["recent_incidents"])
            assert "Internal only" not in str(dashboard)


# ---- payroll ----
class TestPayroll:
    def test_payroll(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/payroll", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        assert isinstance(d["periods"], list) and len(d["periods"]) > 0
        assert d["current"] == d["periods"][0]
        page = session.get(f"{BASE_URL}/api/payroll?limit=1", headers=guard_headers)
        assert page.status_code == 200 and page.json()["periods"] == [d["current"]]
        assert page.json()["next_cursor"] == (d["current"]["id"] if len(d["periods"]) > 1 else None)
        assert not {"notes", "comments", "history", "clock_entry_ids", "import_shift_keys"} & set(d["current"])
        stages = {p["status"] for p in d["periods"]}
        assert stages.issubset({"submitted", "under_review", "approved", "released", "paid"})
        assert isinstance(d["total_hours"], (int, float))
        assert isinstance(d["total_gross"], (int, float))


# ---- profile ----
class TestProfile:
    def test_profile(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/profile", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        assert d["user"]["email"] == GUARD_EMAIL
        assert isinstance(d["equipment"], list)


# ---- compliance ----
class TestCompliance:
    def test_date_only_credential_expiry(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/compliance/status", headers=guard_headers)
        assert r.status_code == 200
        documents = r.json()["documents"]
        assert documents
        assert documents[0]["compliance_status"] in {"valid", "expiring", "expiring_soon", "expired"}
        assert isinstance(documents[0]["days_until_expiry"], int)


# ---- onboarding ----
class TestOnboarding:
    def test_onboarding(self, session, guard_headers):
        r = session.get(f"{BASE_URL}/api/onboarding/status", headers=guard_headers)
        assert r.status_code == 200
        d = r.json()
        assert "percent" in d and 0 <= d["percent"] <= 100
        assert d["total"] == 5
