import asyncio
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import job_worker
import notifications
from jobs import enqueue
from object_storage import ObjectStorage


class InsertCollection:
    def __init__(self):
        self.documents = []

    async def insert_one(self, document):
        self.documents.append(document)


class FakeDatabase:
    def __init__(self):
        self.notification_jobs = InsertCollection()


def test_local_object_storage_round_trip(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    storage = ObjectStorage(tmp_path, production=False)
    asyncio.run(storage.put("attachments/record.pdf", b"%PDF-test", "application/pdf"))
    assert asyncio.run(storage.exists("attachments/record.pdf")) is True
    content, content_type = asyncio.run(storage.get("attachments/record.pdf"))
    assert content == b"%PDF-test"
    assert content_type is None
    asyncio.run(storage.delete("attachments/record.pdf"))
    assert asyncio.run(storage.exists("attachments/record.pdf")) is False
    asyncio.run(storage.delete("attachments/record.pdf"))
    with pytest.raises(ValueError):
        asyncio.run(storage.get("../outside.txt"))


def test_s3_object_storage_delete_uses_configured_bucket(tmp_path, monkeypatch):
    class FakeS3:
        def __init__(self):
            self.deleted = []

        def delete_object(self, **kwargs):
            self.deleted.append(kwargs)

    monkeypatch.setenv("STORAGE_BACKEND", "s3")
    monkeypatch.setenv("S3_BUCKET", "private-test-bucket")
    storage = ObjectStorage(tmp_path, production=False)
    fake = FakeS3()
    storage._client = fake
    asyncio.run(storage.delete("attachments/record.pdf"))
    assert fake.deleted == [{"Bucket": "private-test-bucket", "Key": "attachments/record.pdf"}]


def test_production_rejects_local_storage(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    with pytest.raises(RuntimeError, match="required in production"):
        ObjectStorage(tmp_path, production=True)


def test_production_rejects_insecure_s3_endpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "s3")
    monkeypatch.setenv("S3_BUCKET", "private-test-bucket")
    monkeypatch.setenv("S3_ENDPOINT_URL", "http://object-store.example")
    monkeypatch.delenv("AWS_ACCESS_KEY_ID", raising=False)
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY", raising=False)
    with pytest.raises(RuntimeError, match="must use HTTPS"):
        ObjectStorage(tmp_path, production=True)


def test_s3_static_credentials_must_be_configured_as_a_pair(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "s3")
    monkeypatch.setenv("S3_BUCKET", "private-test-bucket")
    monkeypatch.delenv("S3_ENDPOINT_URL", raising=False)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "key-only")
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY", raising=False)
    with pytest.raises(RuntimeError, match="configured together"):
        ObjectStorage(tmp_path, production=False)


def test_notification_job_is_persisted_without_logging_payload():
    database = FakeDatabase()
    job_id = asyncio.run(enqueue(database, "email", {"to": "guard@example.com", "subject": "Notice"}, "notice:1"))
    document = database.notification_jobs.documents[0]
    assert document["id"] == job_id
    assert document["status"] == "queued"
    assert document["idempotency_key"] == "notice:1"
    assert document["payload"]["to"] == "guard@example.com"


def test_trial_enqueues_only_inbox_work(monkeypatch):
    monkeypatch.setenv("APP_ENV", "staging")
    database = FakeDatabase()
    for kind in ("email", "sms", "push", "password_reset", "unknown"):
        assert asyncio.run(enqueue(database, kind, {"private": "sentinel"})) is None
    assert database.notification_jobs.documents == []
    for kind in ("community_reply", "shift_reminder"):
        assert asyncio.run(enqueue(database, kind, {"recipients": ["guard"]}))
    assert [job["kind"] for job in database.notification_jobs.documents] == ["community_reply", "shift_reminder"]
    assert all(job["delivery_environment"] == "staging" for job in database.notification_jobs.documents)


def test_worker_delivers_email(monkeypatch):
    delivered = []

    async def send_email(to, subject, html, text):
        delivered.append((to, subject, html, text))
        return True

    monkeypatch.setattr(job_worker.notif, "send_email", send_email)
    job = {"kind": "email", "payload": {"to": "guard@example.com", "subject": "Notice", "html": "<p>Hi</p>", "text": "Hi"}}
    asyncio.run(job_worker.deliver(job, object()))
    assert delivered == [("guard@example.com", "Notice", "<p>Hi</p>", "Hi")]


def test_production_delivery_requires_production_origin(monkeypatch):
    monkeypatch.setattr(job_worker.notif, "APP_ENV", "production")
    for source in (None, "development", "test", "staging"):
        for kind in ("email", "sms", "push", "shift_reminder", "community_reply", "password_reset"):
            job = {"kind": kind}
            if source:
                job["delivery_environment"] = source
            with pytest.raises(job_worker.DeliveryEnvironmentMismatch):
                asyncio.run(job_worker.deliver(job, None))


def test_worker_rejects_unknown_job_kind():
    with pytest.raises(RuntimeError, match="Unsupported job kind"):
        asyncio.run(job_worker.deliver({"kind": "unknown", "payload": {}}, object()))


class ProviderResponse:
    def __init__(self, status_code=202):
        self.status_code = status_code


class ProviderClient:
    requests = []
    status_code = 202

    def __init__(self, **kwargs):
        self.options = kwargs

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def post(self, url, **kwargs):
        self.requests.append((url, kwargs, self.options))
        return ProviderResponse(self.status_code)


def test_email_template_treats_user_input_as_plain_text():
    html = notifications.email_template("<b>name</b>", ["<img src=x>", "A & B"], "Open", "javascript:invalid")
    assert "&lt;b&gt;name&lt;/b&gt;" in html and "A &amp; B" in html
    assert "<img" not in html and "javascript:" not in html


def test_sendgrid_omits_empty_content(monkeypatch):
    ProviderClient.requests = []
    ProviderClient.status_code = 202
    monkeypatch.setattr(notifications, "EMAIL_ENABLED", True)
    monkeypatch.setattr(notifications.httpx, "AsyncClient", ProviderClient)
    assert not asyncio.run(notifications.send_email("guard@example.invalid", "Test", "", " "))
    assert asyncio.run(notifications.send_email("guard@example.invalid", "Test", "<p>Test</p>"))
    assert len(ProviderClient.requests) == 1
    assert ProviderClient.requests[0][1]["json"]["content"] == [{"type": "text/html", "value": "<p>Test</p>"}]


def test_sendgrid_http_delivery_uses_authenticated_provider_request(monkeypatch):
    ProviderClient.requests = []
    ProviderClient.status_code = 202
    monkeypatch.setattr(notifications, "EMAIL_ENABLED", True)
    monkeypatch.setattr(notifications, "SENDGRID_API_KEY", "test-key")
    monkeypatch.setattr(notifications, "SENDGRID_FROM", "verified@example.invalid")
    monkeypatch.setattr(notifications.httpx, "AsyncClient", ProviderClient)
    delivered = asyncio.run(notifications.send_email(
        "guard@example.invalid", "Shift notice", "<p>Assigned</p>", "Assigned",
    ))
    assert delivered is True
    url, request, options = ProviderClient.requests[0]
    assert url == "https://api.sendgrid.com/v3/mail/send"
    assert request["headers"] == {"Authorization": "Bearer test-key"}
    assert request["json"]["personalizations"][0]["to"][0]["email"] == "guard@example.invalid"
    assert request["json"]["from"]["email"] == "verified@example.invalid"
    assert "tracking_settings" not in request["json"]
    assert options["timeout"] == 15.0
    assert asyncio.run(notifications.send_email(
        "guard@example.invalid", "Reset", "<p>Reset</p>", "Reset", disable_tracking=True,
    ))
    settings = ProviderClient.requests[-1][1]["json"]["tracking_settings"]
    assert settings["click_tracking"] == {"enable": False, "enable_text": False}
    assert settings["open_tracking"] == {"enable": False}


def test_twilio_http_delivery_uses_basic_auth_and_form_payload(monkeypatch):
    ProviderClient.requests = []
    ProviderClient.status_code = 201
    monkeypatch.setattr(notifications, "SMS_ENABLED", True)
    monkeypatch.setattr(notifications, "TWILIO_SID", "AC-test")
    monkeypatch.setattr(notifications, "TWILIO_TOKEN", "auth-test")
    monkeypatch.setattr(notifications, "TWILIO_FROM", "+14165550100")
    monkeypatch.setattr(notifications.httpx, "AsyncClient", ProviderClient)
    delivered = asyncio.run(notifications.send_sms("+14165550101", "Shift changed"))
    assert delivered is True
    url, request, _options = ProviderClient.requests[0]
    assert url.endswith("/Accounts/AC-test/Messages.json")
    assert request["auth"] == ("AC-test", "auth-test")
    assert request["data"] == {"Body": "Shift changed", "From": "+14165550100", "To": "+14165550101"}


def test_notification_provider_rejection_is_reported(monkeypatch):
    ProviderClient.requests = []
    ProviderClient.status_code = 429
    monkeypatch.setattr(notifications, "EMAIL_ENABLED", True)
    monkeypatch.setattr(notifications.httpx, "AsyncClient", ProviderClient)
    assert asyncio.run(notifications.send_email("guard@example.invalid", "Notice", "<p>Notice</p>")) is False


class PushDatabase:
    def __init__(self, tokens=None):
        from unittest.mock import AsyncMock
        self.push_devices = AsyncMock()
        self.notification_jobs = AsyncMock()
        self.notification_jobs.update_one.return_value.matched_count = 1
        self.users = AsyncMock()
        self.users.distinct.return_value = ["guard-1"]
        self.refresh_tokens = AsyncMock()
        self.refresh_tokens.distinct.return_value = ["family"]
        if tokens is None:
            tokens = ["ExponentPushToken[active]", "ExponentPushToken[expired]"]
        from unittest.mock import MagicMock
        self.push_devices.find = MagicMock()
        self.push_devices.distinct.side_effect = lambda key, query: [entry[key] for entry in query["$or"]]
        rows = [{"_id": str(i), "device_token": token, "user_id": "guard-1",
                 "family_id": "family", "registration_id": f"reg-{i}"} for i, token in enumerate(tokens)]
        self.push_devices.find.return_value.sort.return_value.limit.return_value.to_list = AsyncMock(
            side_effect=[rows[i:i+100] for i in range(0, len(rows), 100)] + [[]],
        )


class PushResponse:
    def raise_for_status(self):
        return None

    def json(self):
        return {"data": [
            {"status": "ok", "id": "ticket-1"},
            {"status": "error", "message": "Device not registered", "details": {"error": "DeviceNotRegistered"}},
        ]}


class PushClient:
    def __init__(self):
        self.requests = []

    async def post(self, path, json):
        self.requests.append((path, json))
        return PushResponse()


def test_worker_sends_expo_push_and_removes_expired_device_token():
    database = PushDatabase()
    client = PushClient()
    job = {"_id": 1, "lease_id": "lease", "kind": "push", "payload": {
        "recipients": ["guard-1"],
        "data": {"title": "Shift changed", "message": "Your shift moved", "screen": "schedule"},
    }}
    asyncio.run(job_worker.deliver(job, client, database))
    assert client.requests[0][0] == "/--/api/v2/push/send"
    assert client.requests[0][1][0]["to"] == "ExponentPushToken[active]"
    assert client.requests[0][1][0]["title"] == notifications.COMPANY["display"]
    assert client.requests[0][1][0]["data"] == {"screen": "notifications"}
    assert "Shift changed" not in str(client.requests) and "Your shift moved" not in str(client.requests)
    database.push_devices.delete_one.assert_awaited_once_with({"_id": "1", "registration_id": "reg-1"})
    assert job["tickets"] == [{"device": "0", "registration": "reg-0", "ticket": "ticket-1"}]


def test_push_worker_delivers_beyond_first_thousand_registrations():
    batches = []

    class Client:
        async def post(self, path, json):
            batches.append(json)
            response = PushResponse()
            response.json = lambda: {"data": [{"status": "ok", "id": m["to"]} for m in json]}
            return response

    database = PushDatabase([f"token-{i}" for i in range(1001)])
    job = {"_id": 1, "lease_id": "lease", "kind": "push", "payload": {
        "recipients": ["guard-1"], "data": {"title": "Notice", "message": "Test"},
    }}
    asyncio.run(job_worker.deliver(job, Client(), database))
    assert [len(batch) for batch in batches] == [100] * 10 + [1]
    assert batches[-1][0]["to"] == "token-1000"
