#!/usr/bin/env python3
"""Validate a DISPTCHR production environment without printing secret values."""

from __future__ import annotations

import argparse
import base64
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlparse


def load_env_file(path: Path) -> None:
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def value(name: str) -> str:
    return os.environ.get(name, "").strip()


def is_https_url(candidate: str) -> bool:
    parsed = urlparse(candidate)
    return parsed.scheme == "https" and bool(parsed.netloc)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--env-file", type=Path)
    args = parser.parse_args()
    if args.env_file:
        load_env_file(args.env_file)

    errors: list[str] = []
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from company_identity import company_identity
    try:
        company_identity(os.environ)
    except ValueError as exc:
        errors.append(str(exc))

    def require(name: str, message: str | None = None) -> str:
        configured = value(name)
        if not configured:
            errors.append(message or f"{name} is required")
        return configured

    if value("APP_ENV") != "production":
        errors.append("APP_ENV must be production")

    mongo = require("MONGO_URL")
    if mongo and not mongo.startswith(("mongodb://", "mongodb+srv://")):
        errors.append("MONGO_URL must be a MongoDB connection string")
    if mongo and any(host in mongo.lower() for host in ("localhost", "127.0.0.1", "0.0.0.0")):
        errors.append("MONGO_URL must use managed MongoDB, not a local host")
    require("DB_NAME")

    if len(require("JWT_SECRET")) < 32:
        errors.append("JWT_SECRET must contain at least 32 characters")
    if len(require("CONTROL_PANEL_API_KEY")) < 32:
        errors.append("CONTROL_PANEL_API_KEY must contain at least 32 characters")
    if len(require("METRICS_TOKEN")) < 32:
        errors.append("METRICS_TOKEN must contain at least 32 characters")

    pii_key = require("PII_ENCRYPTION_KEY")
    if pii_key:
        try:
            if len(base64.urlsafe_b64decode(pii_key.encode("ascii"))) != 32:
                raise ValueError
        except (ValueError, UnicodeEncodeError):
            errors.append("PII_ENCRYPTION_KEY must be a valid 32-byte Fernet key")

    origins = [item.strip() for item in require("CORS_ORIGINS").split(",") if item.strip()]
    if not origins or any(not is_https_url(origin) for origin in origins):
        errors.append("CORS_ORIGINS must contain only HTTPS origins")
    if any("localhost" in origin.lower() or "127.0.0.1" in origin for origin in origins):
        errors.append("CORS_ORIGINS must not contain local development origins")
    if value("SESSION_COOKIE_SECURE").lower() != "true":
        errors.append("SESSION_COOKIE_SECURE must be true")
    if value("ALLOW_PUBLIC_REGISTRATION").lower() != "false":
        errors.append("ALLOW_PUBLIC_REGISTRATION must be false")

    redis = require("RATE_LIMIT_STORAGE_URI")
    if redis and urlparse(redis).scheme not in {"redis", "rediss"}:
        errors.append("RATE_LIMIT_STORAGE_URI must use redis:// or rediss://")
    if redis and any(host in redis.lower() for host in ("localhost", "127.0.0.1", "memory://")):
        errors.append("RATE_LIMIT_STORAGE_URI must use managed Redis")

    if value("STORAGE_BACKEND") != "s3":
        errors.append("STORAGE_BACKEND must be s3")
    require("S3_BUCKET")
    require("S3_REGION")
    endpoint = value("S3_ENDPOINT_URL")
    if endpoint and not is_https_url(endpoint):
        errors.append("S3_ENDPOINT_URL must use HTTPS when configured")
    access_key = value("AWS_ACCESS_KEY_ID")
    secret_key = value("AWS_SECRET_ACCESS_KEY")
    if bool(access_key) != bool(secret_key):
        errors.append("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be configured together")
    if not access_key and not value("AWS_WEB_IDENTITY_TOKEN_FILE") and not value("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"):
        errors.append("S3 credentials are required unless the runtime supplies an AWS identity")

    if value("MALWARE_SCAN_MODE") != "clamav":
        errors.append("MALWARE_SCAN_MODE must be clamav")
    require("CLAMAV_HOST")
    try:
        clamav_port = int(value("CLAMAV_PORT") or "3310")
        if not 1 <= clamav_port <= 65535:
            raise ValueError
    except ValueError:
        errors.append("CLAMAV_PORT must be between 1 and 65535")
    try:
        if not 1 <= int(value("CLAMAV_TIMEOUT_SECONDS") or "15") <= 120:
            raise ValueError
    except ValueError:
        errors.append("CLAMAV_TIMEOUT_SECONDS must be between 1 and 120")

    sendgrid_key = require("SENDGRID_API_KEY")
    if sendgrid_key and not sendgrid_key.startswith("SG."):
        errors.append("SENDGRID_API_KEY does not have the expected SendGrid format")
    sender = require("SENDGRID_FROM_EMAIL")
    if sender and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", sender):
        errors.append("SENDGRID_FROM_EMAIL must be a valid verified sender address")

    twilio_sid = require("TWILIO_ACCOUNT_SID")
    if twilio_sid and not re.fullmatch(r"AC[a-fA-F0-9]{32}", twilio_sid):
        errors.append("TWILIO_ACCOUNT_SID does not have the expected Twilio format")
    require("TWILIO_AUTH_TOKEN")
    e164 = re.compile(r"\+[1-9]\d{7,14}")
    for phone_key in ("TWILIO_FROM_NUMBER", "DISPATCH_PHONE"):
        configured = require(phone_key)
        if configured and not e164.fullmatch(configured):
            errors.append(f"{phone_key} must use E.164 format")

    if errors:
        print("Production configuration is NOT ready:", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1

    print("Production configuration is ready. Secret values were not printed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
