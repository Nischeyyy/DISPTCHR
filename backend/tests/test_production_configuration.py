import os
from pathlib import Path
import subprocess
import sys
import pytest


BACKEND = Path(__file__).resolve().parents[1]


def production_environment() -> dict[str, str]:
    environment = os.environ.copy()
    environment.update({
        "APP_ENV": "production",
        "MONGO_URL": "mongodb://database.invalid:27017",
        "DB_NAME": "disptchr_test",
        "JWT_SECRET": "production-test-secret-with-more-than-32-characters",
        "JWT_ALGORITHM": "HS256",
        "ALLOW_PUBLIC_REGISTRATION": "false",
        "SESSION_COOKIE_SECURE": "true",
        "PII_ENCRYPTION_KEY": "XsEh4JQ9QnQ6PqZDCf2fEvWguzVhKqM5-3xYpKz0OHU=",
        "CONTROL_PANEL_API_KEY": "control-test-secret-with-more-than-32-characters",
        "METRICS_TOKEN": "metrics-test-secret-with-more-than-32-characters",
        "CORS_ORIGINS": "https://app.example.invalid,https://panel.example.invalid",
        "RATE_LIMIT_STORAGE_URI": "redis://cache.example.invalid:6379/0",
        "STORAGE_BACKEND": "s3",
        "S3_BUCKET": "disptchr-production-test",
        "MALWARE_SCAN_MODE": "clamav",
        "CLAMAV_HOST": "clamav.example.invalid",
        "AWS_EC2_METADATA_DISABLED": "true",
        "SENDGRID_API_KEY": "SG.sendgrid-test-value",
        "SENDGRID_FROM_EMAIL": "notifications@example.invalid",
        "TWILIO_ACCOUNT_SID": "AC11111111111111111111111111111111",
        "TWILIO_AUTH_TOKEN": "twilio-test-token",
        "TWILIO_FROM_NUMBER": "+14165550123",
        "DISPATCH_PHONE": "+14165550124",
    })
    return environment


def import_server(environment: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", "import server"],
        cwd=BACKEND,
        env=environment,
        text=True,
        capture_output=True,
        timeout=20,
        check=False,
    )


def test_complete_production_configuration_imports_without_network_access():
    result = import_server(production_environment())
    assert result.returncode == 0, result.stderr


def test_production_configuration_rejects_localhost_cors_origin():
    environment = production_environment()
    environment["CORS_ORIGINS"] = "http://localhost:5050"
    result = import_server(environment)
    assert result.returncode != 0
    assert "production HTTPS origins" in result.stderr


def test_production_configuration_rejects_invalid_dispatch_number():
    environment = production_environment()
    environment["DISPATCH_PHONE"] = "416-555-0124"
    result = import_server(environment)
    assert result.returncode != 0
    assert "E.164" in result.stderr


def test_production_configuration_rejects_disabled_malware_scanning():
    environment = production_environment()
    environment["MALWARE_SCAN_MODE"] = "disabled"
    result = import_server(environment)
    assert result.returncode != 0
    assert "MALWARE_SCAN_MODE=clamav" in result.stderr


def test_production_configuration_rejects_insecure_manager_cookie():
    environment = production_environment()
    environment["SESSION_COOKIE_SECURE"] = "false"
    result = import_server(environment)
    assert result.returncode != 0
    assert "SESSION_COOKIE_SECURE must be true" in result.stderr


@pytest.mark.parametrize("origin", [
    "https://localhost", "https://127.0.0.2", "https://[::1]", "https://*.example.org",
    "https://app.example.org/path", "https://email@app.example.org", "https://host:99999",
    "https://app.example.org?debug", "https://app.example.org#anchor", "https://app.example.org/",
])
def test_shared_production_origin_checks(origin):
    from production_settings import valid_origin
    assert not valid_origin(origin)
    assert valid_origin("https://app.example.org:8443")


def test_api_and_preflight_reject_shared_credentials_without_logging_them():
    env = production_environment()
    env["METRICS_TOKEN"] = env["JWT_SECRET"]
    for result in (import_server(env), subprocess.run(
        [sys.executable, "../scripts/validate-production-env.py"], env=env,
        cwd=BACKEND, capture_output=True, text=True, timeout=20, check=False,
    )):
        assert result.returncode != 0
        assert "distinct credentials" in result.stderr
        assert env["JWT_SECRET"] not in result.stdout + result.stderr


@pytest.mark.parametrize(("key", "value"), [
    ("SENDGRID_API_KEY", ""), ("TWILIO_AUTH_TOKEN", "   "), ("APP_ENV", "prodution"),
])
def test_worker_rejects_invalid_configuration_before_contacting_database(key, value):
    env = production_environment()
    env.update({key: value, "PYTHON_DOTENV_DISABLED": "1"})
    result = subprocess.run([sys.executable, "-c", "import job_worker"], env=env,
                            cwd=BACKEND, capture_output=True, text=True, timeout=20, check=False)
    assert result.returncode != 0
    assert key in result.stderr


def test_worker_health_rejects_bad_clock_values():
    from datetime import datetime, timezone, timedelta
    from worker_status import heartbeat_age
    now = datetime.now(timezone.utc)
    for invalid in [None, "", "wrong", now.replace(tzinfo=None).isoformat(), (now + timedelta(days=1)).isoformat()]:
        assert heartbeat_age({"heartbeat_at": invalid}, now) is None
    assert heartbeat_age({"heartbeat_at": (now - timedelta(seconds=12)).isoformat()}, now) == 12


def test_hosted_trial_requires_secure_auth_without_delivery_credentials():
    environment = production_environment()
    environment["APP_ENV"] = "staging"
    for key in list(environment):
        if key.startswith(("TWILIO_", "SENDGRID_", "DISPATCH_PHONE")):
            del environment[key]
    result = import_server(environment)
    assert result.returncode == 0, result.stderr
    environment["SESSION_COOKIE_SECURE"] = "false"
    result = import_server(environment)
    assert result.returncode != 0 and "SESSION_COOKIE_SECURE" in result.stderr


def test_hosted_trial_suppresses_delivery_even_with_credentials():
    result = subprocess.run(
        [sys.executable, "-c", """
import asyncio
import job_worker as worker
assert not worker.notif.EMAIL_ENABLED and not worker.notif.SMS_ENABLED
for kind in ("email", "sms", "push", "password_reset"):
    try:
        asyncio.run(worker.deliver({"kind": kind}, None))
    except worker.Suppressed:
        continue
    raise AssertionError(kind)
"""],
        cwd=BACKEND, env={**production_environment(), "APP_ENV": "staging"},
        capture_output=True, text=True, timeout=20, check=False,
    )
    assert result.returncode == 0, result.stderr
