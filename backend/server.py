"""Skyhawk Security Operations - Backend API
JWT-based authentication, shift management, time clock, wallet, incidents, payroll, announcements.
"""
import asyncio
import agreements
import inbox
import io
import re
import os
import hmac
import uuid
import json
import base64
import hashlib
import logging
import secrets
import mimetypes
import time
import struct
from pathlib import Path
from urllib.parse import quote, unquote, urlparse
from datetime import datetime, timedelta, timezone, date
from zoneinfo import ZoneInfo
from typing import Optional, List, Annotated, Literal
from contextlib import asynccontextmanager

import jwt
import bcrypt
from cryptography.fernet import Fernet
from fastapi import FastAPI, APIRouter, HTTPException, Depends, status, Query, Request, Response, UploadFile, File
from starlette.datastructures import UploadFile as MultipartFile
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DocumentTooLarge
import scheduling
from scheduling import ScheduleStore, validate_shift_interval
from timesheet_import import parse_workbook
from payroll_records import (
    FINAL, GUARD_FIELDS, GUARD_SUMMARY, check_transition, guard_period, pay_amounts, revision_filter,
    check_clock_hours, check_clock_source, clock_amounts, clock_source, review_overlaps, serialize_clock,
)
from guard_schedule import add_guard_locations, announcement_audience, available_listing, local_period, parse_datetime_utc, valid_shift_rate
from dotenv import load_dotenv
from pydantic import AfterValidator, BaseModel, EmailStr, Field, StringConstraints
import notification_reviews
from pymongo import ReturnDocument
from pymongo.errors import BulkWriteError, DuplicateKeyError, PyMongoError, ServerSelectionTimeoutError  # noqa: F401
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas as pdf_canvas
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest
from redis.asyncio import Redis
from redis.exceptions import RedisError
import sentry_sdk
import notifications as notif
from notifications import COMPANY
from production_settings import auth_errors, environment_name
from worker_status import heartbeat_age
from object_storage import ObjectStorage
from malware_scanner import MalwareDetectedError, MalwareScanner, MalwareScannerUnavailableError
from jobs import backfill_reminders, enqueue as enqueue_job, job_document, schedule_reminder

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")


def image_release(path=Path("/etc/disptchr-release")):
    try:
        release = path.read_text(encoding="ascii")
    except FileNotFoundError:
        return {}
    if not re.fullmatch(r"ds-[1-9][0-9]{0,19}-[1-9][0-9]{0,9}", release):
        raise RuntimeError("Invalid packaged release identifier")
    return {"release": release}


IMAGE_RELEASE = image_release()


def _require_env(key: str) -> str:
    """Read a required environment variable; fail fast with a clear message if absent."""
    v = os.environ.get(key)
    if not v:
        raise RuntimeError(
            f"Required environment variable '{key}' is not set. "
            "Set it in your deployment environment (Openship -> api service -> Environment, "
            "or backend/.env locally) and restart."
        )
    return v


MONGO_URL = _require_env("MONGO_URL")
DB_NAME = _require_env("DB_NAME")
JWT_SECRET = _require_env("JWT_SECRET")
JWT_ALGORITHM = os.environ.get("JWT_ALGORITHM", "HS256")
ACCESS_TOKEN_MINUTES = int(os.environ.get("ACCESS_TOKEN_MINUTES", "15"))
MANAGER_SESSION_HOURS = int(os.environ.get("MANAGER_SESSION_HOURS", "8"))
REFRESH_TOKEN_DAYS = int(os.environ.get("REFRESH_TOKEN_DAYS", "30"))
APP_ENV = environment_name(os.environ)
IS_HOSTED = APP_ENV in {"staging", "production"}
if IS_HOSTED:
    config_errors = auth_errors(os.environ)
    if config_errors:
        raise RuntimeError(", ".join(config_errors))
    if APP_ENV == "production":
        _require_env("DISPATCH_PHONE")
ALLOW_PUBLIC_REGISTRATION = os.environ.get("ALLOW_PUBLIC_REGISTRATION", "false").strip().lower() == "true"
SESSION_COOKIE_NAME = os.environ.get(
    "SESSION_COOKIE_NAME",
    "__Host-disptchr_session" if IS_HOSTED else "disptchr_session",
)
SESSION_COOKIE_SECURE = os.environ.get("SESSION_COOKIE_SECURE", "true" if IS_HOSTED else "false").strip().lower() == "true"
CORS_ORIGINS = [origin.strip() for origin in os.environ.get(
    "CORS_ORIGINS",
    "http://127.0.0.1:5050,http://localhost:5050,http://127.0.0.1:3000,http://localhost:3000",
).split(",") if origin.strip()]
RATE_LIMIT_STORAGE_URI = os.environ.get("RATE_LIMIT_STORAGE_URI", "memory://").strip()
if IS_HOSTED and RATE_LIMIT_STORAGE_URI == "memory://":
    raise RuntimeError("RATE_LIMIT_STORAGE_URI must use shared Redis storage in production")
if IS_HOSTED:
    parsed_redis = urlparse(RATE_LIMIT_STORAGE_URI)
    if parsed_redis.scheme not in {"redis", "rediss"}:
        raise RuntimeError("RATE_LIMIT_STORAGE_URI must use redis:// or rediss:// in production")
    if parsed_redis.hostname in {"localhost", "127.0.0.1", "::1"}:
        raise RuntimeError("RATE_LIMIT_STORAGE_URI must not use a local Redis host in production")
redis_client = None if RATE_LIMIT_STORAGE_URI == "memory://" else Redis.from_url(
    RATE_LIMIT_STORAGE_URI,
    socket_connect_timeout=3,
    socket_timeout=3,
    health_check_interval=30,
)
CONTROL_PANEL_API_KEY = os.environ.get("CONTROL_PANEL_API_KEY", "")
METRICS_TOKEN = os.environ.get("METRICS_TOKEN", "").strip()
SENTRY_DSN = os.environ.get("SENTRY_DSN", "").strip()
DISPATCH_PHONE = os.environ.get("DISPATCH_PHONE", "").strip()
if DISPATCH_PHONE and not re.fullmatch(r"\+[1-9]\d{7,14}", DISPATCH_PHONE):
    raise RuntimeError("DISPATCH_PHONE must use E.164 format, for example +14165551234")

_configured_pii_key = os.environ.get("PII_ENCRYPTION_KEY", "").strip()
if IS_HOSTED and not _configured_pii_key:
    raise RuntimeError("Required environment variable 'PII_ENCRYPTION_KEY' is not set in production")
if not _configured_pii_key:
    _configured_pii_key = base64.urlsafe_b64encode(
        hashlib.sha256(f"{JWT_SECRET}:local-pii".encode()).digest()
    ).decode()
try:
    pii_cipher = Fernet(_configured_pii_key.encode())
except (TypeError, ValueError) as exc:
    raise RuntimeError("PII_ENCRYPTION_KEY must be a valid Fernet key") from exc

UPLOAD_DIR = ROOT_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
(UPLOAD_DIR / "paystubs").mkdir(exist_ok=True)
(UPLOAD_DIR / "attachments").mkdir(exist_ok=True)
storage = ObjectStorage(UPLOAD_DIR, IS_HOSTED)
malware_scanner = MalwareScanner(IS_HOSTED)
MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
ALLOWED_UPLOAD_TYPES = {
    "image/jpeg", "image/png", "image/webp", "image/heic",
    "application/pdf",
}

RESET_TOKEN_TTL_MINUTES = 30
OAUTH_SCHEME = "bearer"

if SENTRY_DSN:
    sentry_sdk.init(dsn=SENTRY_DSN, environment=APP_ENV, traces_sample_rate=float(os.environ.get("SENTRY_TRACES_SAMPLE_RATE", "0.1")))

HTTP_REQUESTS = Counter("disptchr_http_requests_total", "HTTP requests", ["method", "route", "status"])
HTTP_LATENCY = Histogram("disptchr_http_request_duration_seconds", "HTTP request duration", ["method", "route"])
NOTIFICATION_DEAD_JOBS = Gauge("disptchr_notification_dead_jobs", "Notification jobs awaiting operator review")
NOTIFICATION_HELD_JOBS = Gauge("disptchr_notification_held_jobs", "Restored notification jobs awaiting review")
NOTIFICATION_DUE = Gauge("disptchr_notification_due_jobs", "Jobs ready to send or waiting on an expired lease")
SOS_UNACKNOWLEDGED = Gauge("disptchr_sos_unacknowledged", "Alerts awaiting acknowledgement")
SOS_OLDEST = Gauge("disptchr_sos_oldest_seconds", "Age of the oldest unacknowledged alert")
NOTIFICATION_WORKER_AGE_SECONDS = Gauge("disptchr_notification_worker_heartbeat_age_seconds", "Seconds since the notification worker heartbeat")

SENSITIVE_USER_FIELDS = (
    "_id", "hashed_password", "session_revision", "sin", "sin_encrypted", "direct_deposit", "schedule_revision", "location_revision", "password_version",
    "sin_last4", "direct_deposit_last4", "onboarding_revision",
    "direct_deposit_encrypted", "mfa_secret_encrypted", "mfa_recovery_hashes", "mfa_last_step",
)
SENSITIVE_USER_PROJECTION = dict.fromkeys(SENSITIVE_USER_FIELDS, False)


def generated_employee_number(role: Literal["employee", "admin"]) -> str:
    kind = "M" if role == "admin" else "E"
    return f"{COMPANY['monogram']}-{kind}-{uuid.uuid4().hex[:12].upper()}"


def safe_user_document(user: dict) -> dict:
    safe = dict(user)
    safe.pop("_id", None)
    for field in SENSITIVE_USER_PROJECTION:
        safe.pop(field, None)
    return safe


def encrypt_private_value(value: str) -> str:
    return pii_cipher.encrypt(value.encode("utf-8")).decode("ascii")

class _JSONFormatter(logging.Formatter):
    """Emit one JSON object per log line for easy machine parsing."""
    _SKIP = frozenset(logging.LogRecord.__dict__) | {
        "args", "msg", "message", "taskName",
    }

    def format(self, record: logging.LogRecord) -> str:
        record.message = record.getMessage()
        doc: dict = {
            "ts": self.formatTime(record, datefmt="%Y-%m-%dT%H:%M:%SZ"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.message,
        }
        if record.exc_info:
            doc["exception"] = self.formatException(record.exc_info)
        extra = {k: v for k, v in record.__dict__.items() if k not in self._SKIP}
        if extra:
            doc["extra"] = extra
        return json.dumps(doc)


_handler = logging.StreamHandler()
_handler.setFormatter(_JSONFormatter())
logging.root.handlers = [_handler]
logging.root.setLevel(logging.INFO)
logger = logging.getLogger("skyhawk")

client = AsyncIOMotorClient(
    MONGO_URL,
    serverSelectionTimeoutMS=5_000,   # fail fast if Atlas is unreachable
    connectTimeoutMS=10_000,
    socketTimeoutMS=30_000,
    maxPoolSize=50,
    minPoolSize=5,
    retryWrites=True,
)
db = client[DB_NAME]
schedules = ScheduleStore(db)

# Rate limiter — shared across all routes
limiter = Limiter(
    key_func=get_remote_address,
    default_limits=["300/minute"],
    storage_uri=RATE_LIMIT_STORAGE_URI,
    storage_options={"socket_connect_timeout": 2, "socket_timeout": 2}
    if RATE_LIMIT_STORAGE_URI != "memory://" else {},
)

# ============================================================
# Utilities
# ============================================================
def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def validate_payroll_period(period_start: str, period_end: str, pay_date: Optional[str] = None) -> None:
    try:
        start_on = date.fromisoformat(period_start[:10])
        end_on = date.fromisoformat(period_end[:10])
        if pay_date:
            date.fromisoformat(pay_date[:10])
    except (TypeError, ValueError):
        raise HTTPException(422, "Payroll dates must use ISO 8601 format")
    if end_on < start_on:
        raise HTTPException(422, "Payroll period end must be on or after its start")


def payroll_period_key(user_id: str, period_start: str, period_end: str) -> str:
    source = f"{user_id}|{period_start[:10]}|{period_end[:10]}"
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


def hash_password(pw: str) -> str:
    normalized = hashlib.sha256(pw.encode("utf-8")).hexdigest().encode("ascii")
    return "bcrypt-sha256$" + bcrypt.hashpw(normalized, bcrypt.gensalt()).decode()


def verify_password(pw: str, hashed: str) -> bool:
    try:
        if hashed.startswith("bcrypt-sha256$"):
            normalized = hashlib.sha256(pw.encode("utf-8")).hexdigest().encode("ascii")
            return bcrypt.checkpw(normalized, hashed.removeprefix("bcrypt-sha256$").encode())
        return bcrypt.checkpw(pw.encode("utf-8"), hashed.encode())
    except Exception:
        return False


def create_access_token(
    user_id: str,
    email: str,
    role: str,
    expires_minutes: Optional[int] = None,
    session_id: Optional[str] = None,
) -> str:
    ttl = expires_minutes if expires_minutes is not None else ACCESS_TOKEN_MINUTES
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "typ": "access",
        "exp": now_utc() + timedelta(minutes=ttl),
        "iat": now_utc(),
    }
    if session_id:
        payload["jti"] = session_id
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _totp_code(secret: str, step: int) -> str:
    key = base64.b32decode(secret.upper() + "=" * ((8 - len(secret) % 8) % 8))
    digest = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{number:06d}"


def _manager_mfa_setup(email: str) -> tuple[dict, dict]:
    secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    recovery_codes = [f"{''.join(secrets.choice(alphabet) for _ in range(4))}-{''.join(secrets.choice(alphabet) for _ in range(4))}" for _ in range(10)]
    stored = {
        "mfa_secret_encrypted": encrypt_private_value(secret),
        "mfa_recovery_hashes": [hashlib.sha256(code.encode()).hexdigest() for code in recovery_codes],
        "mfa_last_step": None,
        "mfa_enabled": True,
    }
    issuer = COMPANY["display"] + " Manager"
    label = quote(f"{issuer}:{email}", safe="")
    uri = f"otpauth://totp/{label}?secret={secret}&issuer={quote(issuer, safe='')}&algorithm=SHA1&digits=6&period=30"
    return stored, {"secret": secret, "otpauth_uri": uri, "recovery_codes": recovery_codes}


async def verify_manager_mfa(user: dict, submitted: Optional[str]) -> bool:
    if not user.get("mfa_enabled") or not user.get("mfa_secret_encrypted") or not submitted:
        return False
    code = submitted.strip().upper()
    if not code.isascii():
        return False
    # Check the same account and enrolment again when consuming either factor.
    # A reset during login must leave the replacement enrolment untouched.
    enrolled = {
        "id": user["id"], "role": "admin", "mfa_enabled": True,
        "access_status": user.get("access_status"), "password_version": user.get("password_version"),
        "mfa_secret_encrypted": user["mfa_secret_encrypted"],
    }
    if re.fullmatch(r"[0-9]{6}", code):
        secret = pii_cipher.decrypt(user["mfa_secret_encrypted"].encode()).decode()
        current_step = int(time.time() // 30)
        for step in (current_step - 1, current_step, current_step + 1):
            if hmac.compare_digest(_totp_code(secret, step), code):
                result = await db.users.update_one(
                    {**enrolled, "$or": [{"mfa_last_step": {"$lt": step}}, {"mfa_last_step": None}, {"mfa_last_step": {"$exists": False}}]},
                    {"$set": {"mfa_last_step": step}},
                )
                return result.modified_count == 1
        return False
    candidate = hashlib.sha256(code.encode()).hexdigest()
    match = next((value for value in user.get("mfa_recovery_hashes", []) if hmac.compare_digest(value, candidate)), None)
    if not match:
        return False
    result = await db.users.update_one({**enrolled, "mfa_recovery_hashes": match}, {"$pull": {"mfa_recovery_hashes": match}})
    return result.modified_count == 1


def refresh_token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def create_refresh_token(user_id: str, family_id: Optional[str] = None) -> tuple[str, str]:
    raw = secrets.token_urlsafe(48)
    # The client can retain this independent, logout-only ticket while offline.
    # It grants no read or refresh access, even before the session is revoked.
    logout = secrets.token_urlsafe(32)
    await db.refresh_tokens.insert_one({
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "family_id": family_id or str(uuid.uuid4()),
        "token_digest": refresh_token_digest(raw),
        "logout_digest": refresh_token_digest(logout),
        "expires_at": now_utc() + timedelta(days=REFRESH_TOKEN_DAYS),
        "created_at": iso(now_utc()),
    })
    return raw, logout


bearer = HTTPBearer(auto_error=False)

MANAGER_PERMISSION_CATALOG = [
    {"key": "dashboard.view", "label": "Dashboard", "description": "View the manager overview and operational totals."},
    {"key": "sos.manage", "label": "SOS Alerts", "description": "Acknowledge and resolve emergency alerts."},
    {"key": "locations.view", "label": "Live Locations", "description": "View on-duty guard locations."},
    {"key": "guards.manage", "label": "Guards", "description": "View and update guard records."},
    {"key": "sites.manage", "label": "Sites & Projects", "description": "View the sites and projects assigned by Ds Panel."},
    {"key": "scheduling.manage", "label": "Scheduling", "description": "Manage shifts, open shifts, and swaps."},
    {"key": "timeclock.manage", "label": "Timeclock", "description": "Review and correct timeclock entries."},
    {"key": "incidents.manage", "label": "Incidents", "description": "Review incidents and update their status."},
    {"key": "payroll.manage", "label": "Payroll", "description": "Prepare, review, and release manager payroll records."},
    {"key": "announcements.manage", "label": "Announcements", "description": "Publish announcements and moderate staff community posts."},
    {"key": "compliance.view", "label": "Compliance", "description": "Review licences and compliance status."},
]
MANAGER_PERMISSION_KEYS = frozenset(item["key"] for item in MANAGER_PERMISSION_CATALOG)


def normalize_manager_permissions(values: Optional[List[str]]) -> list[str]:
    if values is None:
        return []
    return sorted({value for value in values if value in MANAGER_PERMISSION_KEYS})


def enforce_manager_permission(user: dict, permission: str | tuple[str, ...]) -> None:
    if user.get("role") != "admin":
        return
    choices = (permission,) if isinstance(permission, str) else permission
    if set(choices).isdisjoint(normalize_manager_permissions(user.get("manager_permissions"))):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This manager access level is disabled")


async def active_managers_with_permission(permission: str, projection: dict, *, session=None) -> list[dict]:
    if permission not in MANAGER_PERMISSION_KEYS:
        return []
    return await db.users.find(
        {
            "role": "admin",
            "access_status": "active",
            "manager_permissions": permission,
        },
        projection, session=session,
    ).to_list(None)


async def managers_with_permission_for_assignment(
    permission: str,
    projection: dict,
    site_id: Optional[str] = None,
    project_id: Optional[str] = None,
    *, session=None,
) -> list[dict]:
    managers = await active_managers_with_permission(permission, projection, session=session)
    # Operational alerts follow the project. Scheduling actions on a record
    # that explicitly links both locations require both assignments.
    locations = []
    if project_id:
        locations.append((db.projects, project_id))
    if site_id and (not project_id or permission == "scheduling.manage"):
        locations.append((db.sites, site_id))
    for collection, location_id in locations:
        assignment = await collection.find_one(
            {"id": location_id}, {"_id": 0, "assignment_scope": 1, "manager_ids": 1}, session=session,
        )
        if not assignment:
            return []
        if assignment.get("assignment_scope", "all") != "all":
            allowed = set(assignment.get("manager_ids") or [])
            managers = [manager for manager in managers if manager["id"] in allowed]
    return managers


def manager_record_filter(site_ids, project_ids, *, allow_unassigned=False, scheduling=False):
    """Match operational records by project first and site-only records by site."""
    project = {"project_id": {"$in": project_ids}}
    if scheduling:
        # Match require_manager_assignment_access for explicitly linked shifts.
        project["site_id"] = {"$in": [None, *site_ids]}
    branches = [{"site_id": {"$in": site_ids}, "project_id": None}, project]
    if allow_unassigned:
        # MongoDB equality with null also includes absent legacy fields.
        branches.append({"site_id": None, "project_id": None})
    return {"$or": branches}


async def attach_assignment_names(records, site_ids, *, include_guard=False):
    """Attach display names without disclosing assignment or employee details."""
    if not records:
        return
    visible_sites = set(site_ids)
    targets = [("site", db.sites, "name"), ("project", db.projects, "name")]
    if include_guard:
        targets.append(("user", db.users, "full_name"))
    for key, collection, field in targets:
        id_key = key + "_id"
        ids = {row[id_key] for row in records if row.get(id_key)}
        if key == "site":
            ids.intersection_update(visible_sites)
        names = {}
        if ids:
            rows = await collection.find({"id": {"$in": list(ids)}}, {"_id": 0, "id": 1, field: 1}).to_list(len(ids))
            names = {row["id"]: row for row in rows}
        for row in records:
            row[key] = names.get(row.get(id_key))


def manager_assignment_filter(manager_id: str) -> dict:
    """Legacy records without an assignment are visible to all managers."""
    return {"$or": [
        {"assignment_scope": "all"},
        {"assignment_scope": {"$exists": False}},
        {"manager_ids": manager_id},
    ]}


async def assigned_site_ids(manager: dict, include_inactive: bool = False) -> list[str]:
    query: dict = manager_assignment_filter(manager["id"])
    if not include_inactive:
        query = {"$and": [query, {"active": {"$ne": False}}]}
    return await db.sites.distinct("id", query)


async def assigned_project_ids(manager: dict, include_inactive: bool = False) -> list[str]:
    query: dict = manager_assignment_filter(manager["id"])
    if not include_inactive:
        query = {"$and": [query, {"active": {"$ne": False}}, {"status": {"$nin": ["completed", "cancelled"]}}]}
    return await db.projects.distinct("id", query)


async def require_assigned_site(manager: dict, site_id: str) -> dict:
    query = {"$and": [{"id": site_id}, manager_assignment_filter(manager["id"])]}
    site = await db.sites.find_one(query, {"_id": 0})
    if not site:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This site is not assigned to your manager account")
    return site


async def require_assigned_project(
    manager: dict, project_id: Optional[str], site_id: Optional[str] = None, include_inactive: bool = False,
) -> Optional[dict]:
    if not project_id:
        return None
    query = {"$and": [
        {"id": project_id},
        manager_assignment_filter(manager["id"]),
    ]}
    if not include_inactive:
        query["$and"].append({"active": {"$ne": False}, "status": {"$nin": ["completed", "cancelled"]}})
    if site_id:
        query["$and"].append({"$or": [{"site_id": site_id}, {"site_id": None}, {"site_id": {"$exists": False}}]})
    project = await db.projects.find_one(query, {"_id": 0})
    if not project:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This project is not assigned to your manager account")
    return project


async def validate_control_manager_assignment(scope: str, manager_ids: list[str], *, session=None) -> list[str]:
    unique_ids = list(dict.fromkeys(manager_ids))
    if scope == "all":
        return []
    if not unique_ids:
        raise HTTPException(422, "Select at least one manager or assign this record to all managers")
    matched = await db.users.count_documents({
        "id": {"$in": unique_ids}, "role": "admin", "access_status": "active",
    }, session=session)
    if matched != len(unique_ids):
        raise HTTPException(422, "One or more selected managers are unavailable")
    return unique_ids


async def add_assignment_attachments(records: list[dict], owner_type: Literal["site", "project"]) -> None:
    owner_ids = [record["id"] for record in records]
    if not owner_ids:
        return
    attachments = db.site_project_attachments.find(
        {"owner_type": owner_type, "owner_id": {"$in": owner_ids}},
        {"_id": 0, "storage_key": 0, "deduplicated": 0},
    ).sort("created_at", 1)
    by_owner: dict[str, list[dict]] = {}
    async for attachment in attachments:
        by_owner.setdefault(attachment["owner_id"], []).append(attachment)
    for record in records:
        record["attachments"] = by_owner.get(record["id"], [])


async def require_manager_assignment_access(
    manager: dict, site_id: Optional[str], project_id: Optional[str], *, existing: bool = False,
) -> tuple[Optional[dict], Optional[dict]]:
    if not site_id and not project_id:
        raise HTTPException(422, "Select a site or an assignment")
    site = await require_assigned_site(manager, site_id) if site_id else None
    project = await require_assigned_project(manager, project_id, include_inactive=existing) if project_id else None
    if not existing:
        if site and site.get("active") is False:
            raise HTTPException(422, "Select an active site")
        if project and site_id and project.get("site_id") != site_id:
            raise HTTPException(422, "The selected site does not match the project")
    return site, project


async def require_manager_record_access(
    manager: dict,
    site_id: Optional[str],
    project_id: Optional[str],
    *,
    allow_unassigned: bool = False, session=None,
) -> None:
    """A site assignment cannot override a restricted or missing project."""
    if project_id:
        project = await db.projects.find_one({
            "$and": [{"id": project_id}, manager_assignment_filter(manager["id"])],
        }, {"_id": 1}, session=session)
        if project:
            return
    elif site_id:
        site = await db.sites.find_one({
            "$and": [{"id": site_id}, manager_assignment_filter(manager["id"])],
        }, {"_id": 1}, session=session)
        if site:
            return
    if not site_id and not project_id and allow_unassigned:
        return
    raise HTTPException(status.HTTP_403_FORBIDDEN, "This record is not assigned to your manager account")


def valid_site_attachment_signature(content_type: str, contents: bytes) -> bool:
    if content_type == "application/pdf":
        return contents.startswith(b"%PDF")
    if content_type == "image/png":
        return contents.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/jpeg":
        return contents.startswith(b"\xff\xd8\xff")
    if content_type == "image/webp":
        return len(contents) >= 12 and contents[:4] == b"RIFF" and contents[8:12] == b"WEBP"
    if content_type == "image/heic":
        return len(contents) >= 12 and contents[4:8] == b"ftyp" and contents[8:12] in {
            b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1",
        }
    return False


async def scan_upload_or_reject(file_name: str, contents: bytes) -> None:
    try:
        await malware_scanner.scan(file_name, contents)
    except MalwareDetectedError as exc:
        raise HTTPException(400, str(exc)) from exc
    except MalwareScannerUnavailableError as exc:
        logger.error("Upload malware scanning failed: %s", exc)
        raise HTTPException(503, "The upload could not be safety-checked. Try again later.") from exc


def required_manager_permission(path: str) -> str | tuple[str, ...] | None:
    normalized = path.removeprefix("/api")
    permission_routes = (
        ("/admin/dashboard", "dashboard.view"),
        ("/admin/employee-badge", "guards.manage"),
        ("/admin/guards", "guards.manage"),
        ("/admin/sites", "sites.manage"),
        ("/admin/site-attachments/", ("sites.manage", "scheduling.manage")),
        ("/admin/scheduling", "scheduling.manage"),
        ("/admin/shifts", "scheduling.manage"),
        ("/admin/open-shifts", "scheduling.manage"),
        ("/admin/shift-swaps", "scheduling.manage"),
        ("/admin/timeclock", "timeclock.manage"),
        ("/admin/incidents", "incidents.manage"),
        ("/incidents", "incidents.manage"),
        ("/admin/preferences/payroll", "payroll.manage"),
        ("/admin/payroll", "payroll.manage"),
        ("/payroll", "payroll.manage"),
        ("/admin/announcements", "announcements.manage"),
        ("/admin/community", "announcements.manage"),
        ("/admin/compliance", "compliance.view"),
        ("/ops/live-locations", "locations.view"),
        ("/sos", "sos.manage"),
    )
    for prefix, permission in permission_routes:
        if normalized.startswith(prefix):
            return permission
    return None


async def get_current_user(request: Request, creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    token = creds.credentials if creds else request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    return await _user_from_access_token(token, request)


async def _user_from_access_token(token: str, request: Optional[Request] = None) -> dict:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        if payload.get("typ") != "access":
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
    except jwt.ExpiredSignatureError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Token expired")
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")

    return await _session_user(user_id, payload.get("jti"), request)


async def _session_user(user_id: str, session_id: Optional[str], request: Optional[Request] = None) -> dict:
    if not user_id or not session_id:
        raise HTTPException(401, "The session is invalid")
    user = await db.users.find_one({"id": user_id}, SENSITIVE_USER_PROJECTION)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User not found")
    if user.get("access_status", "active") != "active":
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account access is disabled")
    if user.get("role") == "admin":
        session = await db.manager_sessions.find_one({
            "id": session_id,
            "user_id": user["id"],
            "expires_at": {"$gte": now_utc()},
        }, {"_id": 0, "id": 1})
        if not session:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Manager session has expired or was revoked")
    elif user.get("role") == "employee":
        if not await db.refresh_tokens.find_one({
            "user_id": user_id, "family_id": session_id,
            "expires_at": {"$gt": now_utc()}, "revoked_at": None,
        }, {"_id": 1}):
            raise HTTPException(401, "Employee session has expired or was revoked")
        if request is not None:
            request.state.employee_session = session_id
    else:
        raise HTTPException(401, "Unknown account role")
    if request is not None:
        request.state.session_id = session_id
        request.state.authenticated_user_id = user_id
    return user


async def send_push(recipients: list[str]):
    if recipients:
        # No private data in provider payloads or on the lock screen.
        await enqueue_job(db, "push", {"recipients": recipients})


async def queue_email(to: str, subject: str, html: str, text: str = "", idempotency_key: Optional[str] = None):
    if to:
        await enqueue_job(db, "email", {"to": to, "subject": subject, "html": html, "text": text}, idempotency_key)


# ============================================================
# Pydantic Models
# ============================================================
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    full_name: str
    phone: Optional[str] = None


class LoginIn(BaseModel):
    email: EmailStr
    password: str
    mfa_code: Optional[str] = Field(default=None, min_length=6, max_length=32)


class AuthOut(BaseModel):
    access_token: str
    refresh_token: Optional[str] = None
    logout_ticket: str
    token_type: str = "bearer"
    user: dict


class ManagerAuthOut(BaseModel):
    user: dict


class RefreshTokenIn(BaseModel):
    refresh_token: str = Field(min_length=32, max_length=500)


class LogoutTicketIn(BaseModel):
    logout_ticket: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class BadgeVerifyIn(BaseModel):
    token: str = Field(min_length=20, max_length=2000)


class ClockInIn(BaseModel):
    shift_id: str = Field(min_length=1, max_length=100)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    selfie_base64: str = Field(min_length=100, max_length=500_000)


class ClockTarget(BaseModel):
    timeclock_id: str = Field(min_length=1, max_length=100)
    expected_revision: int = Field(ge=0, strict=True)


class ClockOutIn(ClockTarget):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    selfie_base64: Optional[str] = None


class BreakIn(ClockTarget):
    action: Literal["start", "end"]


class AckIn(BaseModel):
    pass


_Photo = Annotated[str, Field(max_length=500_000)]  # ~375 KB per image

class IncidentIn(BaseModel):
    request_id: uuid.UUID
    type: Literal["incident", "injury", "lost_found", "property_damage"]
    site_id: Optional[str] = Field(default=None, max_length=100)
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=5_000)]
    severity: Literal["low", "medium", "high", "critical"] = "medium"
    witness_name: Optional[str] = Field(default=None, max_length=200)
    witness_contact: Optional[str] = Field(default=None, max_length=200)
    photos: List[_Photo] = Field(default=[], max_length=5)  # max 5 base64 images
    attested: Literal[True]


class RegisterPushIn(BaseModel):
    user_id: Optional[str] = None
    platform: Literal["ios", "android"]
    device_token: str = Field(min_length=20, max_length=300)


class ClaimShiftIn(BaseModel):
    pass


class SiteAckIn(BaseModel):
    site_id: str


class SOSIn(BaseModel):
    request_id: Optional[uuid.UUID] = None
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    message: Optional[str] = Field(default=None, max_length=500)


class IncidentStatusIn(BaseModel):
    status: str = Field(max_length=30)
    expected_revision: int = Field(ge=0)
    note: Optional[str] = Field(default=None, max_length=2000)
    assigned_to: Optional[str] = Field(default=None, min_length=1, max_length=100)
    internal_note: Optional[str] = Field(default=None, max_length=2000)


class LocationPingIn(BaseModel):
    timeclock_id: str = Field(min_length=1, max_length=100)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)


class SwapRequestIn(BaseModel):
    expected_revision: Optional[int] = Field(default=None, ge=0, strict=True)
    reason: Optional[str] = Field(default=None, max_length=500)


class SwapOfferIn(BaseModel):
    offer_id: Optional[str] = Field(default=None, min_length=1, max_length=100)


class SwapActionIn(SwapOfferIn):
    action: str  # approve | reject
    reason: Optional[str] = Field(default=None, max_length=500)


class PayrollCalculateIn(BaseModel):
    user_id: str = Field(min_length=1, max_length=100)
    period_start: str = Field(min_length=10, max_length=50)
    period_end: str = Field(min_length=10, max_length=50)
    pay_date: str = Field(min_length=10, max_length=50)
    hourly_rate: float = Field(gt=0, le=1000, multiple_of=0.01)
    overtime_threshold: float = Field(ge=0, le=1000, multiple_of=0.01)
    overtime_multiplier: float = Field(ge=1, le=10, multiple_of=0.01)
    tax_rate: float = Field(ge=0, le=1)
    time_zone: str = Field(min_length=1, max_length=100)


def _validate_expiry(value: str) -> str:
    try:
        if date.fromisoformat(value).isoformat() == value:
            return value
    except ValueError:
        pass
    raise ValueError("Enter a valid expiry date in YYYY-MM-DD format")


ExpiryDate = Annotated[str, AfterValidator(_validate_expiry)]
OptionalExpiry = ExpiryDate | Literal[""] | None


class WalletDocIn(BaseModel):
    type: str = Field(max_length=50)
    name: str = Field(max_length=200)
    number: str = Field(max_length=100)
    expiry: ExpiryDate


class CommunityPostIn(BaseModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    type: str = Field(default="post", max_length=20)  # post | announcement | event | recognition
    audience: str = Field(default="All Staff", max_length=50)
    attachments: List[dict] = Field(default_factory=list, max_length=10)


class CommunityCommentIn(BaseModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class CommunityEditIn(BaseModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    attachments: List[dict] = Field(default_factory=list, max_length=10)


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=12, max_length=128)


class ForgotPasswordIn(BaseModel):
    email: EmailStr


class ResetPasswordIn(BaseModel):
    token: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


class SettingsIn(BaseModel):
    push_notifications: Optional[bool] = None
    location_sharing: Optional[bool] = None
    shift_reminders: Optional[bool] = None
    community_notifications: Optional[bool] = None


class ManagerPayrollPreferencesIn(BaseModel):
    features: Optional[dict[str, bool]] = None
    columns: Optional[dict[str, bool]] = None
    timesheet_columns: Optional[dict[str, bool]] = None


class OnboardingInput(BaseModel):
    model_config = {"str_strip_whitespace": True, "str_min_length": 1, "extra": "forbid"}


class OnboardingDocIn(OnboardingInput):
    type: str = Field(max_length=50)
    name: str = Field(max_length=200)
    number: str = Field(max_length=100)
    expiry: str = Field(max_length=50)
    attachment_url: Optional[str] = Field(default=None, max_length=500)


class OnboardingSINIn(OnboardingInput):
    sin: str = Field(min_length=9, max_length=11)


class OnboardingDirectDepositIn(OnboardingInput):
    institution: str = Field(max_length=10)
    transit: str = Field(max_length=10)
    account: str = Field(max_length=20)


class OnboardingEmergencyContactIn(OnboardingInput):
    name: str = Field(max_length=200)
    phone: str = Field(max_length=50)
    relation: str = Field(max_length=50)


class OnboardingAgreementsIn(OnboardingInput):
    signed: bool = Field(strict=True)
    revision: int = Field(strict=True, ge=1)
    digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    name: str = Field(max_length=200)


# ============================================================
# App
# ============================================================
@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        await schedules.configure(IS_HOSTED)
        await ensure_indexes()
        logger.info("Database indexes ensured")
        await backfill_reminders(db)
    except Exception as exc:
        logger.critical("Database startup failed (%s)", type(exc).__name__)
        raise
    notif.log_status()
    yield
    if redis_client is not None:
        await redis_client.aclose()
    client.close()


app = FastAPI(
    title=f"{COMPANY['display']} Ops API",
    lifespan=lifespan,
    docs_url=None if IS_HOSTED else "/docs",
    redoc_url=None,
    openapi_url=None if IS_HOSTED else "/openapi.json",
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.middleware("http")
async def request_observability(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", request_id):
        request_id = str(uuid.uuid4())
    request.state.request_id = request_id
    started = time.perf_counter()
    status = 500
    method = request.method if request.method in {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"} else "OTHER"
    try:
        response = await call_next(request)
        status = response.status_code
    finally:
        # Never use arbitrary paths or record identifiers as Prometheus labels.
        route_path = getattr(request.scope.get("route"), "path", "unmatched")
        HTTP_REQUESTS.labels(method, route_path, str(status)).inc()
        HTTP_LATENCY.labels(method, route_path).observe(time.perf_counter() - started)
    response.headers["X-Request-ID"] = request_id
    return response


@app.middleware("http")
async def enforce_cookie_request_origin(request: Request, call_next):
    """Block cross-site mutations when authentication comes from a browser cookie."""
    if (
        request.method in {"POST", "PUT", "PATCH", "DELETE"}
        and request.cookies.get(SESSION_COOKIE_NAME)
        and not request.headers.get("authorization")
    ):
        origin = request.headers.get("origin")
        if origin not in CORS_ORIGINS:
            return JSONResponse(status_code=403, content={"detail": "Untrusted request origin"})
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RedisError)
async def rate_limit_storage_unavailable(request: Request, exc: RedisError) -> JSONResponse:
    logger.error("Shared rate limiter unavailable (%s)", type(exc).__name__)
    return JSONResponse(status_code=503, headers={"Retry-After": "10"},
                        content={"detail": "Request limits unavailable. Try again shortly."})


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Catch-all for unhandled exceptions — log with context, return a safe 500."""
    if isinstance(exc, HTTPException):
        raise exc
    logger.error(
        "Unhandled exception on %s %s",
        request.method,
        getattr(request.scope.get("route"), "path", "unmatched"),
        exc_info=exc,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected error occurred. Please try again."},
    )


api = APIRouter(prefix="/api")


async def collect_delivery_metrics():
    now = now_utc()
    dead, due, worker, active, oldest, held = await asyncio.gather(
        db.notification_jobs.count_documents(notification_reviews.PENDING),
        db.notification_jobs.count_documents({"$or": [
            {"status": "queued", "available_at": {"$lte": iso(now)}},
            {"status": "processing", "leased_until": {"$lte": iso(now)}},
        ]}),
        db.worker_health.find_one({"worker": "notifications", "delivery_environment": APP_ENV,
                                   "expires_at": {"$gt": now}},
                                  {"_id": 0, "heartbeat_at": 1}, sort=[("heartbeat_at", -1)]),
        db.sos_alerts.count_documents({"status": "active"}),
        db.sos_alerts.find_one({"status": "active"}, {"_id": 0, "created_at": 1}, sort=[("created_at", 1)]),
        db.notification_jobs.count_documents({"status": "recovery_hold"}),
    )
    age = heartbeat_age(worker, now)
    NOTIFICATION_WORKER_AGE_SECONDS.set(age if age is not None else float("inf"))
    NOTIFICATION_DEAD_JOBS.set(dead)
    NOTIFICATION_HELD_JOBS.set(held)
    NOTIFICATION_DUE.set(due)
    SOS_UNACKNOWLEDGED.set(active)
    SOS_OLDEST.set(max(0.0, (now - parse_datetime_utc(oldest["created_at"])).total_seconds()) if oldest else 0)
    return dead, age, held


@app.get("/internal/metrics", include_in_schema=False)
async def metrics(request: Request):
    if not METRICS_TOKEN or not hmac.compare_digest(request.headers.get("x-metrics-token", ""), METRICS_TOKEN):
        raise HTTPException(404, "Not found")
    try:
        await collect_delivery_metrics()
    except Exception:
        raise HTTPException(503, "Notification metrics unavailable")
    return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/internal/live", include_in_schema=False)
async def live(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return {"status": "ok", **IMAGE_RELEASE}


@api.get("/health")
async def health():
    """Readiness probe. Returns 503 if a required dependency is unreachable."""
    try:
        await db.command("ping")
        async with asyncio.timeout(6):
            await asyncio.gather(storage.healthcheck(), malware_scanner.healthcheck())
        dependencies: dict[str, str | int | float] = {
            "mongodb": "connected",
            "object_storage": "connected",
            "malware_scanner": "connected",
        }
        if redis_client is not None:
            await asyncio.wait_for(redis_client.ping(), timeout=4)
            dependencies["redis"] = "connected"
        elif IS_HOSTED:
            raise RuntimeError("Shared Redis is not configured")

        dead_jobs, worker_age, held_jobs = await collect_delivery_metrics()
        dependencies["notification_dead_jobs"] = dead_jobs
        dependencies["notification_held_jobs"] = held_jobs
        if IS_HOSTED and held_jobs:
            raise RuntimeError("Restored notifications require review")

        if worker_age is not None:
            dependencies["notification_worker_age_seconds"] = round(worker_age, 1)
            dependencies["notification_worker"] = "connected" if worker_age <= 90 else "stale"
        else:
            dependencies["notification_worker"] = "missing"

        if IS_HOSTED and dependencies["notification_worker"] != "connected":
            raise RuntimeError("Notification worker heartbeat is unavailable or stale")
        return {"status": "ok", "dependencies": dependencies}
    except Exception as exc:
        logger.warning("Health check failed: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Required dependency unavailable")


async def ensure_indexes():
    await db.users.create_index("email", unique=True)
    await db.users.create_index("id", unique=True)
    await db.users.create_index([("role", 1), ("full_name", 1), ("id", 1)])
    await db.onboarding.create_index("user_id", unique=True)
    await db.wallet_documents.create_index([("user_id", 1), ("created_at", -1)])
    await db.shifts.create_index("id", unique=True)
    await db.shifts.create_index([("status", 1), ("start", 1)])
    await db.shifts.create_index(
        [("claimed_from_open", 1), ("user_id", 1)],
        unique=True,
        partialFilterExpression={"claimed_from_open": {"$type": "string"}},
    )
    await db.shifts.create_index([("start", 1), ("id", 1)])
    await db.shifts.create_index([("user_id", 1), ("start", 1), ("id", 1)])
    await db.open_shifts.create_index([("start", 1), ("id", 1)])
    await db.open_shifts.create_index("id", unique=True)
    await db.open_shifts.create_index([("end", 1), ("start", 1)])
    await db.sites.create_index("id", unique=True)
    await db.projects.create_index("id", unique=True)
    await db.projects.create_index([("site_id", 1), ("active", 1), ("name", 1)])
    await db.site_project_attachments.create_index("id", unique=True)
    await db.site_project_attachments.create_index([("owner_type", 1), ("owner_id", 1), ("created_at", 1)])
    # Historical uploads may already contain repeated files. Keep their IDs and links intact.
    await db.site_project_attachments.create_index(
        [("owner_type", 1), ("owner_id", 1), ("sha256", 1)],
        unique=True, partialFilterExpression={"deduplicated": True},
    )
    await db.announcements.create_index("id", unique=True)
    await db.announcements.create_index([("recipient_ids", 1), ("posted_at", -1), ("id", -1)])
    await db.announcements.create_index([("posted_at", -1), ("id", -1)])
    await db.incidents.create_index("id", unique=True)
    for field in ("user_id", "assigned_to", "site_id", "project_id", "status"):
        await db.incidents.create_index([(field, 1), ("created_at", -1), ("id", -1)])
    # SOS and pre-upgrade incidents have no client submission key.
    await db.incidents.create_index(
        [("user_id", 1), ("request_id", 1)], unique=True,
        partialFilterExpression={"request_id": {"$type": "string"}},
    )
    await db.timeclock.create_index("id", unique=True)
    for key in ("user_id", "site_id", "project_id"):
        await db.timeclock.create_index([(key, 1), ("clock_in", -1), ("id", -1)])
    await db.timeclock_adjustments.create_index([("entry_id", 1), ("revision", 1)], unique=True)
    await db.timeclock_adjustments.create_index([("entry_id", 1), ("changed_at", -1), ("id", -1)])
    await db.master_approvals.create_index("sequence", unique=True)
    await db.master_approvals.create_index("entry_id", unique=True)
    await db.timeclock.create_index([("shift_id", 1), ("clock_out", 1)])
    # Enforce this across workers even if both requests passed the initial read.
    await db.timeclock.create_index(
        "user_id", name="one_active_clock_per_guard", unique=True,
        partialFilterExpression={"clock_out": None},
    )
    await db.payroll.create_index("id", unique=True)
    await db.payroll.create_index("period_key", unique=True, sparse=True)
    await db.payroll.create_index("import_shift_keys", unique=True, sparse=True)
    await db.payroll.create_index("clock_entry_ids", unique=True, sparse=True)
    await db.payroll.create_index([("user_id", 1), ("period_end", -1), ("id", -1)])
    await db.payroll_previews.create_index("expires_at", expireAfterSeconds=0)
    # Legacy push_tokens have no session binding and must never be used for delivery.
    await db.push_devices.create_index([("user_id", 1), ("family_id", 1)])
    await db.push_devices.create_index("expires_at", expireAfterSeconds=0)
    await db.refresh_tokens.create_index("token_digest", unique=True)
    await db.refresh_tokens.create_index("logout_digest", sparse=True, unique=True)
    await db.refresh_tokens.create_index("expires_at", expireAfterSeconds=0)
    await db.refresh_tokens.create_index([("user_id", 1), ("family_id", 1)])
    await db.manager_sessions.create_index("id", unique=True)
    await db.manager_sessions.create_index("expires_at", expireAfterSeconds=0)
    await db.manager_sessions.create_index([("user_id", 1), ("created_at", -1)])
    await db.sos_alerts.create_index("id", unique=True)
    # Older app versions have no retry key and may create multiple distinct alerts.
    await db.sos_alerts.create_index(
        [("user_id", 1), ("request_id", 1)], unique=True,
        partialFilterExpression={"request_id": {"$type": "string"}},
    )
    await db.sos_alerts.create_index([("status", 1), ("created_at", -1), ("id", -1)])
    await db.shift_swaps.create_index("id", unique=True)
    await db.shift_swaps.create_index([("status", 1), ("start", 1)])
    await db.shift_swaps.create_index([("volunteer_id", 1), ("volunteered_at", -1), ("id", -1)])
    for field in ("requester_id", "status"):
        await db.shift_swaps.create_index([(field, 1), ("created_at", -1), ("id", -1)])
    await db.shift_swaps.create_index([("status", 1), ("start", 1), ("id", 1)])
    duplicate_active_swaps = await db.shift_swaps.aggregate([
        {"$match": {"status": {"$in": ["open", "accepted", "processing"]}}},
        {"$group": {"_id": "$shift_id", "count": {"$sum": 1}}},
        {"$match": {"count": {"$gt": 1}}},
        {"$limit": 1},
    ]).to_list(1)
    if duplicate_active_swaps:
        raise RuntimeError(
            f"Multiple active swap requests exist for shift {duplicate_active_swaps[0]['_id']}; "
            "resolve the conflicting records before starting the API"
        )
    await db.shift_swaps.update_many(
        {"status": {"$in": ["open", "accepted", "processing"]}},
        [{"$set": {"active_shift_id": "$shift_id"}}],
    )
    await db.shift_swaps.update_many(
        {"status": {"$nin": ["open", "accepted", "processing"]}, "active_shift_id": {"$exists": True}},
        {"$unset": {"active_shift_id": ""}},
    )
    await db.shift_swaps.create_index("active_shift_id", unique=True, sparse=True)
    await db.location_pings.create_index([("timeclock_id", 1), ("ts", -1)])
    await db.community_posts.create_index("id", unique=True)
    await db.community_posts.create_index([("created_at", -1), ("id", -1)])
    await db.community_posts.create_index([("type", 1), ("created_at", -1)])
    await db.password_resets.create_index("user_id", unique=True)
    await db.password_resets.create_index("token_digest", unique=True, sparse=True)
    await db.password_resets.delete_many({"expires_at": {"$type": "string"}})
    await db.password_resets.create_index("expires_at", expireAfterSeconds=0)
    await db.notifications.create_index([("user_id", 1), ("created_at", -1), ("id", -1)])
    await db.notifications.create_index([("user_id", 1), ("id", 1)])
    await db.notifications.create_index("announcement_id", sparse=True)
    await db.access_audit.create_index([("occurred_at", -1)])
    await db.stored_files.create_index([("category", 1), ("stored_name", 1)], unique=True)
    await db.stored_files.create_index([("owner_id", 1), ("created_at", -1)])
    await db.notification_jobs.create_index("id", unique=True)
    await db.notification_jobs.create_index("idempotency_key", unique=True, sparse=True)
    await db.notification_jobs.create_index([("status", 1), ("available_at", 1), ("created_at", 1)])
    await db.notification_jobs.create_index([("status", 1), ("leased_until", 1)])
    for sort_key in ("updated_at", "review.at"):
        await db.notification_jobs.create_index([(sort_key, -1), ("id", -1)],
                                                partialFilterExpression={"status": "dead"})
    await db.notification_jobs.create_index("purge_at", expireAfterSeconds=0, sparse=True)
    await db.worker_health.create_index("expires_at", expireAfterSeconds=0)
    await db.worker_health.create_index([("worker", 1), ("heartbeat_at", -1)])
    await db.control_request_nonces.create_index("nonce", unique=True)
    await db.control_request_nonces.create_index("expires_at", expireAfterSeconds=0)
    await db.notifications.create_index([("user_id", 1), ("read", 1), ("created_at", -1), ("id", -1)])
    # One-time compatibility backfill. Once present, missing permission fields
    # are treated as no access rather than silently granting future routes.
    await db.users.update_many(
        {"role": "admin", "access_status": {"$exists": False}},
        {"$set": {"access_status": "active"}},
    )
    await db.users.update_many(
        {"role": "admin", "manager_permissions": {"$exists": False}},
        {"$set": {"manager_permissions": sorted(MANAGER_PERMISSION_KEYS)}},
    )
    await migrate_protected_file_urls()


async def migrate_protected_file_urls():
    """Move legacy public upload paths to the authenticated file endpoint."""
    await db.payroll.update_many(
        {"pay_stub_url": {"$regex": r"^/uploads/paystubs/"}},
        [{"$set": {"pay_stub_url": {"$replaceOne": {
            "input": "$pay_stub_url",
            "find": "/uploads/paystubs/",
            "replacement": "/api/files/paystubs/",
        }}}}],
    )
    await db.wallet_documents.update_many(
        {"attachment_url": {"$regex": r"^/uploads/attachments/"}},
        [{"$set": {"attachment_url": {"$replaceOne": {
            "input": "$attachment_url",
            "find": "/uploads/attachments/",
            "replacement": "/api/files/attachments/",
        }}}}],
    )
    await db.community_posts.update_many(
        {"attachments.url": {"$regex": r"^/uploads/attachments/"}},
        [{"$set": {"attachments": {"$map": {
            "input": {"$ifNull": ["$attachments", []]},
            "as": "attachment",
            "in": {"$mergeObjects": ["$$attachment", {
                "url": {"$replaceOne": {
                    "input": "$$attachment.url",
                    "find": "/uploads/attachments/",
                    "replacement": "/api/files/attachments/",
                }}
            }]},
        }}}}],
    )




# ============================================================
# AUTH
# ============================================================
@api.get("/")
async def root():
    return {"service": f"{COMPANY['display']} Ops API", "status": "online"}


@api.post("/auth/register", response_model=AuthOut)
@limiter.limit("5/minute")
async def register(request: Request, body: RegisterIn):
    if not ALLOW_PUBLIC_REGISTRATION:
        raise HTTPException(403, "Guard accounts must be created by an authorized manager")
    existing = await db.users.find_one({"email": body.email.lower()})
    if existing:
        raise HTTPException(400, "Email already registered")
    user_id = str(uuid.uuid4())
    user = {
        "id": user_id,
        "email": body.email.lower(),
        "hashed_password": await asyncio.to_thread(hash_password, body.password),
        "full_name": body.full_name,
        "phone": body.phone,
        "role": "employee",
        "access_status": "active",
        "employee_number": generated_employee_number("employee"),
        "licence_number": None,
        "licence_expiry": None,
        "certifications": [],
        "employment_status": "Onboarding",
        "photo_url": None,
        "emergency_contact": None,
        "onboarding_complete": False,
        "preferences": {
            "push_notifications": True,
            "location_sharing": True,
            "shift_reminders": True,
            "community_notifications": True,
        },
        "created_at": iso(now_utc()),
    }
    await db.users.insert_one(user)
    family_id = str(uuid.uuid4())
    token = create_access_token(user_id, user["email"], "employee", session_id=family_id)
    refresh_token, logout = await create_refresh_token(user_id, family_id)
    result = {"access_token": token, "refresh_token": refresh_token, "logout_ticket": logout,
              "user": safe_user_document(user)}
    result.update(token_type=OAUTH_SCHEME)
    return result


async def login_still_current(user):
    # A director reset or disable can finish while the password / MFA check is
    # in flight. Check again after session creation, before returning credentials.
    # Serialize successful sign-ins against revocation transactions. A transaction
    # that took its snapshot before this session existed must retry its cleanup.
    result = await db.users.update_one({
        "id": user["id"], "role": user["role"], "password_version": user.get("password_version"),
        "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
    }, {"$inc": {"session_revision": 1}})
    return result.matched_count == 1


@api.post("/auth/login", response_model=AuthOut)
@limiter.limit("10/minute")
async def login(request: Request, response: Response, body: LoginIn):
    user = await db.users.find_one({"email": body.email.lower()})
    if not user or not await asyncio.to_thread(verify_password, body.password, user["hashed_password"]):
        raise HTTPException(401, "Invalid email or password")
    if user.get("access_status", "active") != "active":
        raise HTTPException(403, "This account has been disabled by company administration")
    if user.get("role") == "admin":
        raise HTTPException(403, "Manager accounts must sign in through the Manager Portal")
    family_id = str(uuid.uuid4())
    token = create_access_token(user["id"], user["email"], user["role"], session_id=family_id)
    refresh_token, logout = await create_refresh_token(user["id"], family_id)
    if not await login_still_current(user):
        await db.refresh_tokens.delete_many({"user_id": user["id"], "family_id": family_id})
        raise HTTPException(401, "Account access changed. Sign in again.")
    result = {"access_token": token, "refresh_token": refresh_token, "logout_ticket": logout,
              "user": safe_user_document(user)}
    result.update(token_type=OAUTH_SCHEME)
    return result


@api.post("/auth/manager-login", response_model=ManagerAuthOut)
@limiter.limit("10/minute")
async def manager_login(request: Request, response: Response, body: LoginIn):
    user = await db.users.find_one({"email": body.email.lower(), "role": "admin"})
    if not user or not await asyncio.to_thread(verify_password, body.password, user["hashed_password"]):
        raise HTTPException(401, "Invalid email, password, or verification code")
    if user.get("access_status", "active") != "active":
        raise HTTPException(403, "This account has been disabled by company administration")
    if not await verify_manager_mfa(user, body.mfa_code):
        raise HTTPException(401, "Invalid email, password, or verification code")
    user["manager_permissions"] = normalize_manager_permissions(user.get("manager_permissions"))
    session_id = str(uuid.uuid4())
    expires_at = now_utc() + timedelta(hours=MANAGER_SESSION_HOURS)
    await db.manager_sessions.insert_one({
        "id": session_id,
        "user_id": user["id"],
        "created_at": now_utc(),
        "expires_at": expires_at,
    })
    if not await login_still_current(user):
        await db.manager_sessions.delete_one({"id": session_id})
        raise HTTPException(401, "Account access changed. Sign in again.")
    token = create_access_token(
        user["id"], user["email"], user["role"],
        expires_minutes=MANAGER_SESSION_HOURS * 60,
        session_id=session_id,
    )
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        max_age=MANAGER_SESSION_HOURS * 3600,
        httponly=True,
        secure=SESSION_COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    return {"user": safe_user_document(user)}


@api.post("/auth/refresh", response_model=AuthOut)
@limiter.limit("20/minute")
async def refresh_access_token(request: Request, body: RefreshTokenIn):
    digest = refresh_token_digest(body.refresh_token)
    current = await db.refresh_tokens.find_one_and_update({
        "token_digest": digest,
        "expires_at": {"$gte": now_utc()},
        "used_at": {"$exists": False},
        "revoked_at": {"$exists": False},
    }, {"$set": {"used_at": now_utc()}}, return_document=ReturnDocument.BEFORE)
    if not current:
        reused = await db.refresh_tokens.find_one({"token_digest": digest})
        if reused and reused.get("family_id"):
            await db.refresh_tokens.delete_many({"family_id": reused["family_id"]})
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired refresh token")
    user = await db.users.find_one({"id": current["user_id"]}, SENSITIVE_USER_PROJECTION)
    if not user or user.get("access_status", "active") != "active" or user.get("role") != "employee":
        await db.refresh_tokens.delete_many({"family_id": current["family_id"]})
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account access is unavailable")
    replacement, logout = await create_refresh_token(user["id"], current["family_id"])
    # A concurrent logout, replay or password reset may have revoked the family
    # between consuming the old refresh token and inserting the replacement.
    if not await db.refresh_tokens.find_one({"token_digest": digest, "revoked_at": None}):
        await db.refresh_tokens.delete_many({"family_id": current["family_id"]})
        raise HTTPException(401, "Session has been revoked")
    await db.push_devices.update_many(
        {"user_id": user["id"], "family_id": current["family_id"]},
        {"$set": {"expires_at": now_utc() + timedelta(days=REFRESH_TOKEN_DAYS)}},
    )
    user.pop("_id", None)
    result = {
        "access_token": create_access_token(user["id"], user["email"], user["role"], session_id=current["family_id"]),
        "refresh_token": replacement,
        "logout_ticket": logout,
        "user": user,
    }
    result.update(token_type=OAUTH_SCHEME)
    return result


@api.post("/auth/logout-native", status_code=204)
async def logout_native(body: LogoutTicketIn | RefreshTokenIn):
    # Keep existing installations working until they refresh or sign in again.
    query = ({"logout_digest": refresh_token_digest(body.logout_ticket)} if isinstance(body, LogoutTicketIn)
             else {"token_digest": refresh_token_digest(body.refresh_token)})

    async def revoke(transaction):
        current = await db.refresh_tokens.find_one(query, {"family_id": 1, "user_id": 1}, session=transaction)
        if current:
            scope = {"user_id": current["user_id"], "family_id": current["family_id"]}
            await db.refresh_tokens.delete_many(scope, session=transaction)
            await db.push_devices.delete_many(scope, session=transaction)

    await schedules.run(revoke)


@api.post("/auth/logout", status_code=204)
async def logout(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        try:
            payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM], options={"verify_exp": False})
            if payload.get("typ") == "access" and payload.get("jti"):
                await db.manager_sessions.delete_one({"id": payload["jti"], "user_id": payload.get("sub")})
        except jwt.PyJWTError:
            pass
    response.delete_cookie(
        SESSION_COOKIE_NAME,
        path="/",
        secure=SESSION_COOKIE_SECURE,
        httponly=True,
        samesite="lax",
    )


@api.get("/auth/me")
async def me(user=Depends(get_current_user)):
    return user


@api.post("/auth/change-password")
@limiter.limit("5/minute")
async def change_password(request: Request, body: ChangePasswordIn, user=Depends(get_current_user)):
    full_user = await db.users.find_one({"id": user["id"]})
    if not full_user or not await asyncio.to_thread(verify_password, body.current_password, full_user["hashed_password"]):
        raise HTTPException(400, "Current password is incorrect")
    hashed = await asyncio.to_thread(hash_password, body.new_password)
    async def change(session):
        result = await db.users.update_one(
            {"id": user["id"], "hashed_password": full_user["hashed_password"]},
            {"$set": {"hashed_password": hashed, "password_version": str(uuid.uuid4())},
             "$inc": {"access_revision": 1}}, session=session,
        )
        if not result.matched_count:
            raise HTTPException(409, "Password already changed. Sign in again.")
        await db.password_resets.delete_many({"user_id": user["id"]}, session=session)
        await db.refresh_tokens.delete_many({"user_id": user["id"]}, session=session)
        await db.push_devices.delete_many({"user_id": user["id"]}, session=session)
        await db.manager_sessions.delete_many({"user_id": user["id"]}, session=session)
    await schedules.run(change)
    return {"status": "password_updated"}


@api.post("/auth/forgot-password")
@limiter.limit("5/minute")
async def forgot_password(request: Request, body: ForgotPasswordIn):
    if notif.STAGING:
        # Same response for all addresses. Never suggest that a trial sent a code.
        raise HTTPException(503, "Reset emails are disabled in this trial. Contact your administrator for help.")
    # The guard app cannot reset a manager's credentials. Queue a reference,
    # never a usable link. Only the worker generates and sends the one-time code.
    async def issue(session):
        user = await db.users.find_one({
            "email": body.email.lower(), "role": "employee",
            "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
        }, ["id", "email", "password_version"], session=session)
        if not user:
            return
        request_id = str(uuid.uuid4())
        now = now_utc()
        await db.password_resets.replace_one({"user_id": user["id"]}, {
            "user_id": user["id"], "request_id": request_id, "email": user["email"],
            "password_version": user.get("password_version"),
            "expires_at": now + timedelta(minutes=RESET_TOKEN_TTL_MINUTES), "created_at": iso(now),
        }, upsert=True, session=session)
        await enqueue_job(db, "password_reset", {"user_id": user["id"], "request_id": request_id},
                          f"password-reset:{user['id']}:{request_id}", session=session)
    await schedules.run(issue)
    return {"status": "if_registered_email_sent"}


@api.post("/auth/reset-password")
@limiter.limit("5/minute")
async def reset_password(request: Request, body: ResetPasswordIn):
    token_digest = hashlib.sha256(body.token.encode("utf-8")).hexdigest()
    async def redeem(session):
        match = await db.password_resets.find_one_and_delete({
            "token_digest": token_digest, "expires_at": {"$gt": now_utc()},
            "request_id": {"$exists": True},
        }, session=session)
        if not match:
            raise HTTPException(400, "Invalid or expired reset code")
        uid = match["user_id"]
        hashed = await asyncio.to_thread(hash_password, body.new_password)
        result = await db.users.update_one({
            "id": uid, "role": "employee", "email": match["email"],
            "password_version": match.get("password_version"),
            "$or": [{"access_status": "active"}, {"access_status": {"$exists": False}}],
        }, {"$set": {"hashed_password": hashed, "password_version": str(uuid.uuid4())},
             "$inc": {"access_revision": 1}}, session=session)
        if not result.matched_count:
            raise HTTPException(400, "Invalid or expired reset code")
        await db.refresh_tokens.delete_many({"user_id": uid}, session=session)
        await db.push_devices.delete_many({"user_id": uid}, session=session)
        await db.access_audit.insert_one({
            "id": str(uuid.uuid4()), "action": "employee.password_reset", "employee_id": uid,
            "occurred_at": iso(now_utc()), "source": "guard-app",
        }, session=session)
    await schedules.run(redeem)
    return {"status": "password_reset"}


# ============================================================
# SETTINGS / PREFERENCES
# ============================================================
# The live map is the only manager view that can expose duty pings.
DUTY_PING_FIELDS = ("last_ping_lat", "last_ping_lng", "last_ping_accuracy_m", "last_ping_ts")
NO_DUTY_PINGS = dict.fromkeys(DUTY_PING_FIELDS, 0)
# Attendance history must never return location fixes, media, internal notes or actor IDs.
GUARD_CLOCK_FIELDS = {"_id": 0, **dict.fromkeys((
    "id", "shift_id", "site_id", "project_id", "revision", "clock_in", "clock_out", "breaks",
    "hours_worked", "manually_adjusted", "adjusted_at", "master_approved_at",
), 1)}
ACTIVE_CLOCK_FIELDS = {**GUARD_CLOCK_FIELDS, "geofence_ok": 1, "geofence_distance_m": 1, "late_clock_in": 1}


@api.get("/settings")
async def get_settings(user=Depends(get_current_user)):
    defaults = {
        "push_notifications": True,
        "location_sharing": True,
        "shift_reminders": True,
        "community_notifications": True,
    }
    return {**defaults, **(user.get("preferences") or {})}


@api.put("/settings")
async def update_settings(body: SettingsIn, user=Depends(get_current_user)):
    updates = {f"preferences.{k}": v for k, v in body.model_dump(exclude_none=True).items()}
    async def save(session):
        await db.users.update_one({"id": user["id"]}, {"$set": updates}, session=session)
        if body.location_sharing is False:
            await db.timeclock.update_many(
                {"user_id": user["id"], "clock_out": None},
                {"$unset": dict.fromkeys(DUTY_PING_FIELDS, "")}, session=session,
            )

    if updates:
        await schedules.run(save)
    fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "preferences": 1})
    if fresh is None:
        raise HTTPException(401, "User not found")
    return await get_settings(fresh)


# ============================================================
# IN-APP NOTIFICATIONS
# ============================================================
InboxCursor = Annotated[Optional[str], Query(min_length=1, max_length=100)]
InboxLimit = Annotated[int, Query(ge=1, le=100)]


@api.get("/notifications")
async def get_notifications(user=Depends(get_current_user), limit: InboxLimit = 60,
                            before: InboxCursor = None, unread_only: bool = False):
    items, next_cursor = await inbox.page(
        db.notifications, {"user_id": user["id"]}, "created_at", limit, before,
        {"_id": 0}, {"read": False} if unread_only else None,
    )
    # Old receipts had a copy of the announcement but no verifiable link.
    for item in items:
        if item.get("category") == "announcement" and not item.get("announcement_id"):
            item.update(title="Earlier announcement", body="Open Announcements to see current messages.")
    # A receipt can outlive a transfer, time change, newer revision or deletion.
    # Resolve all links against the guard's current assignments in one read.
    ids = [item["shift_id"] for item in items if item.get("shift_id")]
    if ids:
        current = {shift["id"]: shift async for shift in db.shifts.find(
            {"id": {"$in": ids}, "user_id": user["id"], "status": {"$ne": "cancelled"}},
            {"id": 1, "start": 1, "instructions_revision": 1},
        )}
        for item in items:
            if not item.get("shift_id"):
                continue
            shift = current.get(item["shift_id"])
            if (not shift or not item.get("shift_start")
                    or parse_datetime_utc(shift["start"]) != parse_datetime_utc(item["shift_start"])
                    or ("shift_revision" in item and item["shift_revision"] != shift.get("instructions_revision", 0))):
                item.pop("shift_id")
                item.pop("shift_start", None)
                item.pop("shift_revision", None)
                item.update(title="Schedule changed", body="Check your schedule for the latest assignments.",
                            open_schedule=True)
    return {"notifications": items, "next_cursor": next_cursor}


@api.get("/notifications/unread-count")
async def get_unread_count(user=Depends(get_current_user)):
    count = await db.notifications.count_documents({"user_id": user["id"], "read": False})
    return {"count": count}


@api.post("/notifications/read-all")
async def mark_all_notifications_read(user=Depends(get_current_user), through: InboxCursor = None):
    owner = {"user_id": user["id"]}
    # Old app versions explicitly marked the whole inbox. New versions send
    # the newest displayed receipt so messages arriving during review stay unread.
    scope = await inbox.boundary(db.notifications, owner, "created_at", through, inclusive=True) if through else {}
    await db.notifications.update_many(
        {**owner, "read": False, **scope},
        {"$set": {"read": True}},
    )
    return {"status": "ok"}


@api.post("/notifications/{notif_id}/read")
async def mark_notification_read(notif_id: str, user=Depends(get_current_user)):
    result = await db.notifications.update_one(
        {"id": notif_id, "user_id": user["id"]},
        {"$set": {"read": True}},
    )
    if not result.matched_count:
        raise HTTPException(404, "Notification not found")
    return {"status": "ok"}


# ============================================================
# FILE UPLOADS
# ============================================================
@api.post("/uploads", status_code=201)
@limiter.limit("20/minute")
async def upload_file(request: Request, file: UploadFile = File(...), user=Depends(get_current_user)):
    if file.content_type not in ALLOWED_UPLOAD_TYPES:
        raise HTTPException(400, f"Unsupported file type: {file.content_type}")
    contents = await file.read()
    if not contents:
        raise HTTPException(400, "The file is empty")
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large (max 10 MB)")
    if not valid_site_attachment_signature(file.content_type, contents):
        raise HTTPException(400, "The file contents do not match its declared type")
    await scan_upload_or_reject(Path(file.filename or "upload").name, contents)
    ext = mimetypes.guess_extension(file.content_type) or ""
    stored_name = f"{uuid.uuid4()}{ext}"
    storage_key = f"attachments/{stored_name}"
    await storage.put(storage_key, contents, file.content_type)
    canonical_url = f"/api/files/attachments/{stored_name}"
    try:
        await db.stored_files.insert_one({
            "id": str(uuid.uuid4()),
            "category": "attachments",
            "stored_name": stored_name,
            "owner_id": user["id"],
            "original_name": file.filename,
            "content_type": file.content_type,
            "byte_size": len(contents),
            "sha256": hashlib.sha256(contents).hexdigest(),
            "created_at": iso(now_utc()),
        })
    except Exception:
        await storage.delete(storage_key)
        raise
    return {
        "url": canonical_url,
        "name": file.filename,
        "content_type": file.content_type,
        "size": len(contents),
        "kind": "image" if file.content_type.startswith("image/") else "pdf",
    }


def _validated_file_path(category: str, filename: str) -> Path:
    if category not in {"attachments", "paystubs"}:
        raise HTTPException(404, "File not found")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", filename) or filename in {".", ".."}:
        raise HTTPException(404, "File not found")
    path = (UPLOAD_DIR / category / filename).resolve()
    expected_parent = (UPLOAD_DIR / category).resolve()
    if path.parent != expected_parent:
        raise HTTPException(404, "File not found")
    return path


async def _validated_file_key(category: str, filename: str) -> str:
    _validated_file_path(category, filename)
    key = f"{category}/{filename}"
    if not await storage.exists(key):
        raise HTTPException(404, "File not found")
    return key


def _stored_file_reference(url: str) -> Optional[tuple[str, str]]:
    match = re.fullmatch(r"/(?:api/files|uploads)/(attachments|paystubs)/([A-Za-z0-9._-]+)", url or "")
    return (match.group(1), match.group(2)) if match else None


def _attachment_filename(url: str) -> Optional[str]:
    reference = _stored_file_reference(url)
    return reference[1] if reference and reference[0] == "attachments" else None


async def _delete_stored_file(url: str) -> None:
    reference = _stored_file_reference(url)
    if not reference:
        return
    category, filename = reference
    await storage.delete(f"{category}/{filename}")
    await db.stored_files.delete_one({"category": category, "stored_name": filename})


async def _validate_post_attachments(
    attachments: List[dict], user_id: str, existing_urls: Optional[set[str]] = None,
) -> List[dict]:
    existing_urls = existing_urls or set()
    normalized = []
    seen = set()
    for item in attachments:
        url = str(item.get("url") or "")
        filename = _attachment_filename(url)
        if not filename:
            raise HTTPException(422, "Community attachments must be uploaded through Disptchr")
        canonical_url = f"/api/files/attachments/{filename}"
        if canonical_url in seen:
            continue
        stored = await db.stored_files.find_one({
            "category": "attachments", "stored_name": filename,
        }, {"_id": 0})
        if not stored or (stored.get("owner_id") != user_id and canonical_url not in existing_urls):
            raise HTTPException(403, "Attachment is unavailable or belongs to another account")
        seen.add(canonical_url)
        normalized.append({
            "url": canonical_url,
            "name": str(stored.get("original_name") or item.get("name") or "Attachment")[:255],
            "content_type": stored.get("content_type"),
            "size": stored.get("byte_size"),
            "kind": "image" if str(stored.get("content_type") or "").startswith("image/") else "pdf",
        })
    return normalized


async def _delete_attachment_if_unreferenced(url: str) -> None:
    filename = _attachment_filename(url)
    if not filename:
        return
    canonical = f"/api/files/attachments/{filename}"
    legacy = f"/uploads/attachments/{filename}"
    if await db.community_posts.find_one({"attachments.url": {"$in": [canonical, legacy]}}, {"_id": 1}):
        return
    if await db.wallet_documents.find_one({"attachment_url": {"$in": [canonical, legacy]}}, {"_id": 1}):
        return
    await storage.delete(f"attachments/{filename}")
    await db.stored_files.delete_one({"category": "attachments", "stored_name": filename})


async def _can_access_file(user: dict, category: str, filename: str) -> bool:
    canonical = f"/api/files/{category}/{filename}"
    legacy = f"/uploads/{category}/{filename}"
    if user.get("role") == "admin":
        permissions = normalize_manager_permissions(user.get("manager_permissions"))
        if category == "paystubs":
            return "payroll.manage" in permissions and bool(await db.payroll.find_one(
                {"pay_stub_url": {"$in": [canonical, legacy]}}, {"_id": 1},
            ))
        if "guards.manage" in permissions and await db.wallet_documents.find_one(
            {"attachment_url": {"$in": [canonical, legacy]}}, {"_id": 1},
        ):
            return True
        return "announcements.manage" in permissions and bool(await db.community_posts.find_one(
            {"attachments.url": {"$in": [canonical, legacy]}}, {"_id": 1},
        ))
    stored = await db.stored_files.find_one({
        "category": category,
        "stored_name": filename,
    })
    if category == "paystubs":
        return bool(await db.payroll.find_one({
            "user_id": user["id"], "status": {"$in": list(FINAL)},
            "pay_stub_url": {"$in": [canonical, legacy]},
        }))
    if stored and stored.get("owner_id") == user["id"]:
        return True
    if await db.wallet_documents.find_one({
        "user_id": user["id"],
        "attachment_url": {"$in": [canonical, legacy]},
    }):
        return True
    # Community attachments are intentionally shared with every signed-in employee.
    return bool(await db.community_posts.find_one({
        "attachments.url": {"$in": [canonical, legacy]},
    }))


def _file_access_token(user_id: str, session_id: str, category: str, filename: str) -> str:
    now = now_utc()
    return jwt.encode({
        "sub": user_id,
        "jti": session_id,
        "scope": "file.read",
        "file": f"{category}/{filename}",
        "iat": now,
        "exp": now + timedelta(minutes=5),
    }, JWT_SECRET, algorithm=JWT_ALGORITHM)


@api.get("/files/{category}/{filename}/access")
async def create_file_access(category: str, filename: str, request: Request, user=Depends(get_current_user)):
    await _validated_file_key(category, filename)
    if not await _can_access_file(user, category, filename):
        raise HTTPException(403, "You do not have access to this file")
    file_token = _file_access_token(user["id"], request.state.session_id, category, filename)
    return {"url": f"/api/files/{category}/{filename}?file_token={file_token}", "expires_in": 300}


def verify_file_bytes(content: bytes, metadata: Optional[dict]):
    # Older records predate digests and can only be checked for size.
    if not metadata:
        return
    if (metadata.get("byte_size", len(content)) != len(content)
            or ("sha256" in metadata and metadata["sha256"] != hashlib.sha256(content).hexdigest())):
        raise HTTPException(503, "File failed integrity verification")


@api.get("/files/{category}/{filename}")
async def download_file(
    category: str,
    filename: str,
    request: Request,
    file_token: Optional[str] = Query(default=None),
):
    key = await _validated_file_key(category, filename)
    if file_token:
        try:
            claims = jwt.decode(file_token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        except jwt.PyJWTError as exc:
            raise HTTPException(401, "Invalid or expired file link") from exc
        if claims.get("scope") != "file.read" or claims.get("file") != f"{category}/{filename}":
            raise HTTPException(403, "File link does not match this file")
        user = await _session_user(claims.get("sub"), claims.get("jti"))
    else:
        header = request.headers.get("authorization", "")
        access_token = header[7:] if header.lower().startswith("bearer ") else request.cookies.get(SESSION_COOKIE_NAME)
        if not access_token:
            raise HTTPException(401, "Not authenticated")
        user = await _user_from_access_token(access_token)
    if not await _can_access_file(user, category, filename):
        raise HTTPException(403, "You do not have access to this file")
    content, stored_content_type = await storage.get(key)
    metadata = await db.stored_files.find_one({"category": category, "stored_name": filename})
    verify_file_bytes(content, metadata)
    download_name = (metadata or {}).get("original_name") or filename
    content_type = (metadata or {}).get("content_type") or stored_content_type or "application/octet-stream"
    return StreamingResponse(io.BytesIO(content), media_type=content_type, headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(download_name)}",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    })


# ============================================================
# DASHBOARD
# ============================================================
def dashboard_rate_key(request: Request) -> str:
    # Guards often share a site network. Only trust the validated session identity.
    uid = getattr(request.state, "authenticated_user_id", None)
    if uid:
        return "dashboard-user:" + hashlib.sha256(uid.encode()).hexdigest()
    return "dashboard-ip:" + get_remote_address(request)


@api.get("/dashboard")
@limiter.limit("60/minute", key_func=dashboard_rate_key)
async def dashboard(request: Request, user=Depends(get_current_user), time_zone: str = "UTC"):
    now = now_utc()
    uid = user["id"]
    _, today_end = local_period(now, time_zone)
    active_clock = await db.timeclock.find_one(
        {"user_id": uid, "clock_out": None}, ACTIVE_CLOCK_FIELDS,
    )
    # A clocked-in overnight assignment takes precedence over today's next start.
    today_shift = None
    if active_clock and active_clock.get("shift_id"):
        today_shift = await db.shifts.find_one(
            {"id": active_clock["shift_id"], "user_id": uid}, {"_id": 0})
    if not today_shift:
        today_shift = await db.shifts.find_one(
            {"user_id": uid, "status": {"$in": ["scheduled", "active"]},
             "start": {"$lt": iso(today_end)}, "end": {"$gt": iso(now)}},
            {"_id": 0}, sort=[("start", 1)],
        )
    next_shift = await db.shifts.find_one(
        {"user_id": uid, "start": {"$gte": iso(now)}, "status": "scheduled"},
        {"_id": 0}, sort=[("start", 1)],
    )
    await add_guard_locations(db, [item for item in (today_shift, next_shift) if item])
    unread_ann = await db.announcements.count_documents({
        **await announcement_audience(db, uid), "read_by": {"$ne": uid},
    })

    # Latest payroll status
    latest_payroll = guard_period(await db.payroll.find_one(
        {"user_id": uid, "status": {"$ne": "cancelled"}}, GUARD_SUMMARY, sort=[("period_end", -1), ("id", -1)]
    ))

    # Licence expiry
    licence_days_remaining = _expiry_days(user.get("licence_expiry"), _credential_today(now))

    emergency_contacts = []
    if DISPATCH_PHONE:
        emergency_contacts.append({"name": "HQ Dispatch", "phone": DISPATCH_PHONE})
    emergency_contacts.append({"name": "911 Emergency", "phone": "911"})
    project = (today_shift or {}).get("project") or {}
    site = (today_shift or {}).get("site") or {}
    if project.get("contact_phone"):
        emergency_contacts.append({"name": project.get("contact_name") or "Project contact",
                                   "phone": project["contact_phone"]})
    if site.get("supervisor_phone") and site["supervisor_phone"] != project.get("contact_phone"):
        emergency_contacts.append({"name": "Site Supervisor", "phone": site["supervisor_phone"]})

    return {
        "today_shift": today_shift,
        "next_shift": next_shift,
        "active_clock": active_clock,
        "unread_announcements": unread_ann,
        "latest_payroll": latest_payroll,
        "licence_days_remaining": licence_days_remaining,
        "emergency_contacts": emergency_contacts,
    }


# ============================================================
# SCHEDULE
# ============================================================
async def _upcoming_page(collection, scope, after, *, marketplace=False):
    if not after:
        return scope
    fields = {"start": 1, "site_id": 1, "project_id": 1}
    anchor = await collection.find_one({**scope, "id": after}, fields)
    if marketplace and anchor:
        await add_guard_locations(db, [anchor], marketplace=True)
    if not anchor or not anchor.get("start") or (marketplace and not available_listing(anchor)):
        raise HTTPException(409, "This schedule changed. Refresh to start again.")
    return {"$and": [scope, {"$or": [
        {"start": {"$gt": anchor["start"]}},
        {"start": anchor["start"], "id": {"$gt": after}},
    ]}]}


@api.get("/schedule")
async def schedule(
    user=Depends(get_current_user),
    range: str = Query("week"),  # week|month
    start: Optional[str] = None,
    end: Optional[str] = None,
    time_zone: str = "UTC",
    after: InboxCursor = None,
    overlap: bool = False,
):
    now = now_utc()
    if start is not None or end is not None:
        if not start or not end:
            raise HTTPException(422, "Specify both schedule boundaries")
        start, end = validate_shift_interval(start, end)
        start, end = parse_datetime_utc(start), parse_datetime_utc(end)
    elif range == "month":
        start = now - timedelta(days=15)
        end = now + timedelta(days=30)
    else:
        start, end = local_period(now, time_zone, week=True)
    # Calendar and timeclock views include assignments already in progress.
    # Legacy start-date lists and weekly accounting still count each shift once.
    scope = {"user_id": user["id"], "start": {"$lt": iso(end)}}
    if overlap:
        scope["end"] = {"$gt": iso(start)}
    else:
        scope["start"]["$gte"] = iso(start)
    query = await _upcoming_page(db.shifts, scope, after)
    rows = await db.shifts.find(query, {"_id": 0}).sort([("start", 1), ("id", 1)]).limit(201).to_list(201)
    shifts = rows[:200]
    await add_guard_locations(db, shifts)
    return {"shifts": shifts, "range_start": iso(start), "range_end": iso(end),
            "next_cursor": shifts[-1]["id"] if len(rows) > 200 else None}


@api.get("/schedule/stats")
async def schedule_stats(user=Depends(get_current_user), time_zone: str = "UTC", sunday: bool = False):
    """Match the guard's local week including daylight saving boundaries."""
    now = now_utc()
    week_start, week_end = local_period(now, time_zone, week=True, sunday=sunday)
    week_shifts = db.shifts.find(
        {"user_id": user["id"], "status": {"$ne": "cancelled"},
         "start": {"$gte": iso(week_start), "$lt": iso(week_end)}},
        {"_id": 0, "start": 1, "end": 1, "pay_rate": 1, "status": 1, "hours_worked": 1},
    )

    week_hours = 0.0
    week_earnings = 0.0
    missing_rate = False
    async for s in week_shifts:
        if s.get("hours_worked") is not None:
            hrs = s["hours_worked"]
        elif s.get("start") and s.get("end"):
            try:
                hrs = (
                    datetime.fromisoformat(s["end"].replace("Z", "+00:00")) -
                    datetime.fromisoformat(s["start"].replace("Z", "+00:00"))
                ).total_seconds() / 3600
            except Exception:
                hrs = 0.0
        else:
            hrs = 0.0
        week_hours += hrs
        if valid_shift_rate(s.get("pay_rate")):
            week_earnings += hrs * s["pay_rate"]
        else:
            missing_rate = True

    upcoming = await db.shifts.count_documents({
        "user_id": user["id"], "status": "scheduled", "start": {"$gte": iso(now)},
    })
    needs_ack = await db.shifts.count_documents({
        "user_id": user["id"], "status": "scheduled",
        "instructions_acknowledged": False, "start": {"$gte": iso(now)},
    })
    active_clock = await db.timeclock.find_one(
        {"user_id": user["id"], "clock_out": None}, ACTIVE_CLOCK_FIELDS,
    )
    return {
        "week_hours": round(week_hours, 1),
        "week_earnings": round(week_earnings, 2),
        "earnings_incomplete": missing_rate,
        "upcoming_shifts": upcoming,
        "needs_ack": needs_ack,
        "active_clock": bool(active_clock),
    }


@api.get("/shifts/{shift_id}")
async def get_shift(shift_id: str, user=Depends(get_current_user)):
    s = await db.shifts.find_one({"id": shift_id, "user_id": user["id"]}, {"_id": 0})
    if not s:
        raise HTTPException(404, "Shift not found")
    await add_guard_locations(db, [s])
    s.setdefault("instructions_revision", 0)
    if s.get("status") == "scheduled":
        s["swap_available"] = _swap_active(s, scheduling.claim_time())
        s["swap_pending"] = s["swap_available"] and bool(await db.shift_swaps.find_one(
            {"active_shift_id": shift_id, "requester_id": user["id"]}, {"_id": 1},
        ))
    return s


class ShiftRevisionIn(BaseModel):
    expected_revision: int = Field(ge=0, le=2**63 - 1, strict=True)


@api.post("/shifts/{shift_id}/acknowledge-instructions")
async def acknowledge_instructions(shift_id: str, body: ShiftRevisionIn, user=Depends(get_current_user)):
    owner = {"id": shift_id, "user_id": user["id"]}
    # Shifts created before revision tracking start at zero. A retry must preserve
    # the first acknowledgement time, even when two devices submit together.
    current = {**owner, "status": "scheduled",
               "instructions_revision": body.expected_revision or {"$in": [None, 0]}}
    fields = {"_id": 0, "instructions_acknowledged_at": 1}
    result = await db.shifts.find_one_and_update(
        {**current, "instructions_acknowledged": {"$ne": True}},
        {"$set": {"instructions_acknowledged": True, "instructions_acknowledged_at": iso(now_utc())}},
        projection=fields, return_document=ReturnDocument.AFTER,
    )
    if result is None:
        result = await db.shifts.find_one({**current, "instructions_acknowledged": True}, fields)
        if result is None:
            if not await db.shifts.find_one(owner, {"_id": 1}):
                raise HTTPException(404, "Shift not found")
            raise HTTPException(409, "The shift changed. Review the latest details before acknowledging.")
    return {"acknowledged": True, "instructions_revision": body.expected_revision,
            "acknowledged_at": result.get("instructions_acknowledged_at")}


# ============================================================
# OPEN SHIFTS
# ============================================================
@api.get("/open-shifts")
async def list_open_shifts(
    user=Depends(get_current_user),
    site_id: Optional[str] = None,
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    after: InboxCursor = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 100,
):
    q = {"end": {"$gt": iso(now_utc())}}
    if site_id:
        q["site_id"] = site_id
    if from_date:
        try:
            q["start"] = {"$gte": iso(parse_datetime_utc(from_date))}
        except (ValueError, OverflowError) as exc:
            raise HTTPException(422, "Invalid start date") from exc
    if to_date:
        try:
            q.setdefault("start", {})["$lte"] = iso(parse_datetime_utc(to_date))
        except (ValueError, OverflowError) as exc:
            raise HTTPException(422, "Invalid end date") from exc
    q = await _upcoming_page(db.open_shifts, q, after, marketplace=True)
    shifts = []
    cursor = db.open_shifts.find(q, {"_id": 0}).sort([("start", 1), ("id", 1)])
    try:
        while len(shifts) <= limit and (batch := await cursor.to_list(limit + 1)):
            await add_guard_locations(db, batch, marketplace=True)
            shifts.extend(item for item in batch if available_listing(item))
    finally:
        await cursor.close()
    next_cursor = shifts[limit - 1]["id"] if len(shifts) > limit else None
    shifts = shifts[:limit]
    assignments = {row["claimed_from_open"]: row async for row in db.shifts.find(
        {"user_id": user["id"], "claimed_from_open": {"$in": [s["id"] for s in shifts]},
         "status": {"$ne": "cancelled"}},
        {"_id": 0, "id": 1, "status": 1, "claimed_from_open": 1, "instructions_revision": 1,
         "site_id": 1, "project_id": 1, "start": 1, "end": 1, "role": 1, "pay_rate": 1},
    )}
    # A manager may have edited an individual assignment since the original
    # posting. Confirm a cancellation against the guard's actual shift.
    await add_guard_locations(db, list(assignments.values()), marketplace=True)
    for s in shifts:
        claimed = s.pop("claimed_by", None) or []
        s["already_claimed"] = user["id"] in claimed
        own = assignments.get(s["id"]) or {}
        s["assigned_shift_id"] = own.get("id")
        if own and s["already_claimed"]:
            own.setdefault("instructions_revision", 0)
            s["assignment"] = own
        s["can_cancel"] = s["already_claimed"] and own.get("status") == "scheduled"
        s["claimed_count"] = len(claimed)
        waiting = s.pop("waitlist", None) or []
        s["on_waitlist"] = user["id"] in waiting
        if s["on_waitlist"]:
            s["waitlist_position"] = waiting.index(user["id"]) + 1
    return {"shifts": shifts, "next_cursor": next_cursor}


class ClaimShiftIn(BaseModel, extra="forbid"):
    action: Literal["claim", "join_waitlist"]


class LeaveWaitlistIn(BaseModel, extra="forbid"):
    action: Literal["leave_waitlist"]


class CancelClaimIn(ShiftRevisionIn, extra="forbid"):
    action: Literal["cancel_claim"]
    assignment_id: str = Field(min_length=1, max_length=100)


@api.post("/open-shifts/{shift_id}/claim")
async def claim_shift(shift_id: str, body: Optional[ClaimShiftIn] = None, user=Depends(get_current_user)):
    if body is None:
        raise HTTPException(409, "Refresh or update the Guard app before claiming a shift.")
    assigned, _ = await schedules.run(lambda session: schedules.claim(
        shift_id, user["id"], session, waitlist=body.action == "join_waitlist"))
    if not assigned:
        return {"status": "waitlisted"}
    return {"status": "claimed", "shift_id": assigned}


@api.post("/open-shifts/{shift_id}/cancel-claim")
async def cancel_claim(shift_id: str, body: CancelClaimIn | LeaveWaitlistIn | None = None,
                       user=Depends(get_current_user)):
    if body is None:
        raise HTTPException(409, "Refresh or update the Guard app before changing your claim or waitlist place.")

    async def cancel(session):
        source = await db.open_shifts.find_one(
            {"id": shift_id, "$or": [{"claimed_by": user["id"]}, {"waitlist": user["id"]}]}, session=session)
        if not source:
            raise HTTPException(404, "Claim or waitlist entry not found")
        claimed = user["id"] in (source.get("claimed_by") or [])
        if body.action == "leave_waitlist":
            if claimed:
                raise HTTPException(409, "You now have this shift. Review the assignment before cancelling.")
        else:
            match = {"id": body.assignment_id, "user_id": user["id"], "claimed_from_open": shift_id,
                     "status": "scheduled", "instructions_revision": body.expected_revision or {"$in": [None, 0]}}
            if not claimed or not await db.shifts.find_one(match, {"_id": 1}, session=session):
                raise HTTPException(409, "This assignment changed. Review the latest shift before cancelling.")
            await schedules.check_clock(body.assignment_id, session)
            if not (await db.shifts.delete_one(match, session=session)).deleted_count:
                raise HTTPException(409, "This assignment changed. Refresh your shifts.")
            await schedules.cancel_swaps(body.assignment_id, session)
        return await schedules.release(shift_id, user["id"], session)

    await schedules.run(cancel)
    return {"status": "cancelled"}


@api.get("/my-claims")
async def my_claims(user=Depends(get_current_user)):
    shifts = await db.shifts.find(
        {"user_id": user["id"], "claimed_from_open": {"$exists": True}},
        {"_id": 0},
    ).sort("start", -1).to_list(50)
    return {"claims": shifts}


# ============================================================
# TIME CLOCK
# ============================================================
def haversine_m(lat1, lon1, lat2, lon2):
    import math
    R = 6371000
    p1 = math.radians(lat1); p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1); dl = math.radians(lon2 - lon1)
    a = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2 * R * math.asin(math.sqrt(a))


def decode_image_base64(value: str) -> Optional[bytes]:
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, TypeError):
        return None
    valid = (
        raw.startswith(b"\xff\xd8\xff")
        or raw.startswith(b"\x89PNG\r\n\x1a\n")
        or (len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP")
        or (len(raw) >= 12 and raw[4:8] == b"ftyp" and raw[8:12] in {
            b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1",
        })
    )
    return raw if valid else None


def image_media_type(contents: bytes) -> tuple[str, str]:
    """Return a trusted content type and extension after signature validation."""
    if contents.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", ".jpg"
    if contents.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", ".png"
    if len(contents) >= 12 and contents[:4] == b"RIFF" and contents[8:12] == b"WEBP":
        return "image/webp", ".webp"
    if len(contents) >= 12 and contents[4:8] == b"ftyp" and contents[8:12] in {
        b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1",
    }:
        return "image/heic", ".heic"
    raise ValueError("Unsupported image signature")


async def store_private_image(prefix: str, contents: bytes) -> dict:
    content_type, extension = image_media_type(contents)
    media_id = str(uuid.uuid4())
    storage_key = f"private-media/{prefix}/{media_id}{extension}"
    await storage.put(storage_key, contents, content_type)
    return {
        "id": media_id,
        "storage_key": storage_key,
        "content_type": content_type,
        "byte_size": len(contents),
        "sha256": hashlib.sha256(contents).hexdigest(),
        "created_at": iso(now_utc()),
    }


async def read_private_image(media: dict) -> bytes:
    contents, _ = await storage.get(media["storage_key"])
    if (len(contents) != media["byte_size"]
            or hashlib.sha256(contents).hexdigest() != media["sha256"]
            or image_media_type(contents)[0] != media["content_type"]):
        raise HTTPException(503, "Image failed integrity verification")
    return contents


async def private_media_response(media: dict, download_name: str) -> Response:
    contents = await read_private_image(media)
    return Response(
        content=contents,
        media_type=media["content_type"],
        headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{quote(download_name)}",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


def valid_selfie_base64(value: str) -> bool:
    return decode_image_base64(value) is not None


@api.get("/timeclock/status")
async def timeclock_status(
    user=Depends(get_current_user),
    timeclock_id: Annotated[Optional[str], Query(min_length=1, max_length=100)] = None,
):
    active = await db.timeclock.find_one(
        {"user_id": user["id"], "clock_out": None},
        {**ACTIVE_CLOCK_FIELDS, "clock_in_lat": 1, "clock_in_lng": 1},
    )
    if active:
        active.setdefault("revision", 0)
    result = {"active": active}
    if timeclock_id:
        # Only an exact, owned, closed entry confirms a lost clock-out response.
        result["completed"] = await db.timeclock.find_one(
            {"user_id": user["id"], "id": timeclock_id, "clock_out": {"$ne": None}},
            {"_id": 0, "id": 1, "clock_out": 1, "hours_worked": 1},
        ) if not active or active["id"] != timeclock_id else None
    return result


async def active_clock_for_action(body: ClockTarget, user):
    active = await db.timeclock.find_one({
        "user_id": user["id"], "id": body.timeclock_id, "clock_out": None,
    })
    if not active or active.get("revision", 0) != body.expected_revision:
        raise HTTPException(409, "Time entry changed. Refresh your timeclock.")
    return active


@api.post("/timeclock/clock-in")
async def clock_in(body: ClockInIn, user=Depends(get_current_user)):
    existing = await db.timeclock.find_one({"user_id": user["id"], "clock_out": None})
    if existing:
        raise HTTPException(400, "Already clocked in. Clock out first.")

    selfie_bytes = decode_image_base64(body.selfie_base64)
    if selfie_bytes is None:
        raise HTTPException(400, "A valid JPEG, PNG, or HEIC selfie is required")
    await scan_upload_or_reject("clock-in-selfie", selfie_bytes)
    sh = await db.shifts.find_one({"id": body.shift_id, "user_id": user["id"], "status": "scheduled"})
    if not sh:
        raise HTTPException(404, "Assigned scheduled shift not found")
    site = await db.sites.find_one({"id": sh.get("site_id")}, {"_id": 0}) if sh.get("site_id") else None
    project = await db.projects.find_one({"id": sh.get("project_id")}, {"_id": 0}) if sh.get("project_id") else None
    work_location = project if sh.get("project_id") else site
    if not work_location or not isinstance(work_location.get("latitude"), (int, float)) or not isinstance(work_location.get("longitude"), (int, float)):
        raise HTTPException(409, "The assigned work location has no verified geofence")
    try:
        shift_start = datetime.fromisoformat(sh["start"].replace("Z", "+00:00"))
        shift_end = datetime.fromisoformat(sh["end"].replace("Z", "+00:00"))
        if shift_start.tzinfo is None: shift_start = shift_start.replace(tzinfo=timezone.utc)
        if shift_end.tzinfo is None: shift_end = shift_end.replace(tzinfo=timezone.utc)
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(409, "The assigned shift has invalid start or end times") from exc
    current_time = now_utc()
    if current_time < shift_start - timedelta(hours=2) or current_time > shift_end + timedelta(hours=4):
        raise HTTPException(409, "Clock-in is outside the allowed shift window")
    distance_m = haversine_m(body.latitude, body.longitude, work_location["latitude"], work_location["longitude"])
    radius_m = max(25, min(float(work_location.get("geofence_radius_m", 200)), 2000))
    geofence_ok = distance_m <= radius_m
    if not geofence_ok:
        raise HTTPException(403, f"You are outside the assigned work-location geofence ({round(distance_m)} m away)")

    # Detect late clock-in (> 15 min after shift start)
    mins_late = (current_time - shift_start).total_seconds() / 60
    late_clock_in = mins_late > 15

    entry_id = str(uuid.uuid4())
    selfie_media = await store_private_image(f"timeclock/{entry_id}/clock-in", selfie_bytes)
    entry = {
        "id": entry_id,
        "user_id": user["id"],
        "shift_id": body.shift_id,
        "site_id": site["id"] if site else None,
        "project_id": project["id"] if project else None,
        "revision": 0,
        "clock_in": iso(now_utc()),
        "clock_in_lat": body.latitude,
        "clock_in_lng": body.longitude,
        "selfie_in_media": selfie_media,
        "geofence_ok": geofence_ok,
        "geofence_distance_m": distance_m,
        "late_clock_in": late_clock_in,
        "clock_out": None,
        "breaks": [],
        "hours_worked": None,
    }
    try:
        await schedules.run(lambda session: schedules.start_clock(sh, entry, session))
    except DuplicateKeyError as exc:
        await storage.delete(selfie_media["storage_key"])
        raise HTTPException(409, "Already clocked in. Refresh your timeclock.") from exc
    except HTTPException as exc:
        if exc.status_code == 409:
            await storage.delete(selfie_media["storage_key"])
        raise
    entry.pop("selfie_in_media", None)
    entry.pop("_id", None)
    return {"entry": entry, "geofence_ok": geofence_ok, "distance_m": distance_m, "late_clock_in": late_clock_in}


@api.post("/timeclock/clock-out")
async def clock_out(body: ClockOutIn, user=Depends(get_current_user)):
    active = await active_clock_for_action(body, user)
    selfie_bytes = None
    if body.selfie_base64:
        selfie_bytes = decode_image_base64(body.selfie_base64)
        if selfie_bytes is None:
            raise HTTPException(400, "A valid JPEG, PNG, WebP, or HEIC selfie is required")
        await scan_upload_or_reject("clock-out-selfie", selfie_bytes)
    clock_out_dt = now_utc()
    clock_in_dt = parse_datetime_utc(active["clock_in"])
    if clock_in_dt >= clock_out_dt:
        raise HTTPException(409, "Clock-in is in the future. Ask a manager to correct the entry.")
    total_seconds = (clock_out_dt - clock_in_dt).total_seconds()
    # Subtract break minutes
    break_seconds = 0
    breaks = active.get("breaks", [])
    for br in breaks:
        if not br.get("end"):
            br["end"] = iso(clock_out_dt)
        b_start = parse_datetime_utc(br["start"])
        b_end = parse_datetime_utc(br["end"])
        break_seconds += max(0, (b_end - b_start).total_seconds())
    hours = round(max(0, total_seconds - break_seconds) / 3600, 2)
    update = {
        "clock_out": iso(clock_out_dt),
        "clock_out_lat": body.latitude,
        "clock_out_lng": body.longitude,
        "breaks": breaks,
        "hours_worked": hours,
    }
    if selfie_bytes:
        update["selfie_out_media"] = await store_private_image(
            f"timeclock/{active['id']}/clock-out", selfie_bytes,
        )
    try:
        await schedules.run(lambda session: schedules.update_clock(active, update, session))
    except HTTPException as exc:
        if selfie_bytes and exc.status_code == 409:
            await storage.delete(update["selfie_out_media"]["storage_key"])
        raise
    return {"hours_worked": hours}


@api.post("/timeclock/break")
async def break_action(body: BreakIn, user=Depends(get_current_user)):
    active = await active_clock_for_action(body, user)
    breaks = active.get("breaks", [])
    if body.action == "start":
        if breaks and not breaks[-1].get("end"):
            raise HTTPException(400, "Already on break")
        breaks.append({"start": iso(now_utc()), "end": None})
    elif body.action == "end":
        if not breaks or breaks[-1].get("end"):
            raise HTTPException(400, "Not on break")
        breaks[-1]["end"] = iso(now_utc())
    else:
        raise HTTPException(400, "Invalid action")
    result = await db.timeclock.update_one(
        {"id": active["id"], "clock_out": None, "revision": active.get("revision")},
        {"$set": {"breaks": breaks}, "$inc": {"revision": 1}},
    )
    if not result.matched_count:
        raise HTTPException(409, "Time entry changed. Refresh your timeclock.")
    return {"breaks": breaks, "revision": body.expected_revision + 1}


@api.get("/timeclock/history")
async def timeclock_history(user=Depends(get_current_user), limit: InboxLimit = 20,
                            before: InboxCursor = None, entry_id: InboxCursor = None):
    entries, cursor = await inbox.page(
        db.timeclock, {"user_id": user["id"]}, "clock_in", limit, before, GUARD_CLOCK_FIELDS,
        {"id": entry_id} if entry_id else None,
    )
    await attach_assignment_names(entries, [e["site_id"] for e in entries if e.get("site_id")])
    return {"entries": entries, "next_cursor": cursor}


async def adjustment_page(entry_id, before, *, manager=False):
    fields = {"_id": 0, "id": 1, "revision": 1, "changed_at": 1, "before": 1, "after": 1}
    if manager:
        fields.update({"reason": 1, "changed_by_name": 1})
    changes, cursor = await inbox.page(
        db.timeclock_adjustments, {"entry_id": entry_id}, "changed_at", 20, before, fields,
        None if manager else {"time_changed": True},
    )
    return {"changes": changes, "next_cursor": cursor}


@api.get("/timeclock/history/{entry_id}/adjustments")
async def guard_time_adjustments(entry_id: str, user=Depends(get_current_user), before: InboxCursor = None):
    if not await db.timeclock.find_one({"id": entry_id, "user_id": user["id"]}, {"_id": 1}):
        raise HTTPException(404, "Time entry not found")
    return await adjustment_page(entry_id, before)


# ============================================================
# WALLET
# ============================================================
@api.get("/wallet")
async def wallet(user=Depends(get_current_user)):
    summary = await _credential_summary(user)
    qr_payload = jwt.encode({
        "sub": user["id"], "employee_number": user.get("employee_number"),
        "typ": "employee_badge", "aud": "disptchr-manager",
        "iat": now_utc(), "exp": now_utc() + timedelta(minutes=5),
    }, JWT_SECRET, algorithm=JWT_ALGORITHM)
    return {
        **summary,
        "employee": {
            "id": user["id"],
            "full_name": user["full_name"],
            "employee_number": user.get("employee_number"),
            "photo_url": user.get("photo_url"),
            "role": user["role"],
            "licence_number": user.get("licence_number"),
            "employment_status": user.get("employment_status"),
        },
        "qr_payload": qr_payload,
        "qr_expires_in_seconds": 300,
    }


# ============================================================
# ANNOUNCEMENTS
# ============================================================
@api.get("/announcements")
async def announcements(user=Depends(get_current_user), limit: InboxLimit = 50,
                        before: InboxCursor = None, announcement_id: InboxCursor = None):
    audience = await announcement_audience(db, user["id"])
    items, cursor = await inbox.page(
        db.announcements, audience, "posted_at", limit, before,
        {"_id": 0, "recipient_ids": 0, "posted_by_id": 0},
        {"id": announcement_id} if announcement_id else None,
    )
    for a in items:
        readers = a.pop("read_by", None) or []
        a["read"] = user["id"] in readers
        a["read_count"] = len(readers)
    return {"announcements": items, "next_cursor": cursor}


@api.post("/announcements/{ann_id}/acknowledge")
async def ack_announcement(ann_id: str, user=Depends(get_current_user)):
    audience = await announcement_audience(db, user["id"])

    async def acknowledge(session):
        announcement = await db.announcements.find_one_and_update(
            {"id": ann_id, **audience}, {"$addToSet": {"read_by": user["id"]}},
            projection={"read_by": 1}, return_document=ReturnDocument.AFTER, session=session,
        )
        if not announcement:
            raise HTTPException(404, "Announcement not found")
        await db.notifications.update_many(
            {"user_id": user["id"], "announcement_id": ann_id}, {"$set": {"read": True}}, session=session)
        return {"acknowledged": True, "read_count": len(announcement["read_by"])}

    return await schedules.run(acknowledge)


# ============================================================
# INCIDENTS
# ============================================================
_INCIDENT_LIST = {"_id": 0, "photos": 0, "signature_base64": 0, "request_id": 0, "request_digest": 0}
_INCIDENT_DETAIL = {**_INCIDENT_LIST, "photo_media": 0}
_GUARD_INCIDENT = {**_INCIDENT_DETAIL, "review_notes": 0, "internal_history": 0, "assigned_to": 0,
                   "assigned_name": 0, "last_updated_by": 0, "reviewed_by": 0, "reviewed_at": 0}
_OPEN_INCIDENTS = ("submitted", "open", "under_review", "escalated")
_SOS_INCIDENT_DESCRIPTION = "Emergency alert recorded. Authorized supervisors can review the details in SOS Alerts."


def protect_sos_details(incident):
    # Old generated reports embedded the message and GPS fix in plain text.
    # Never expose those copies through the incident permission or guard history.
    if (incident.get("sos_alert_id") or (incident.get("attestation") or {}).get("source") == "sos"
            or (not incident.get("attestation") and str(incident.get("description", "")).startswith("SOS ALERT triggered by ")
                and ". GPS:" in str(incident.get("description", "")))):
        incident["description"] = _SOS_INCIDENT_DESCRIPTION
        for field in ("location_description", "latitude", "longitude", "message", "sos_alert_id"):
            incident.pop(field, None)
    return incident


async def incident_reviewers(incident, session=None):
    managers = await managers_with_permission_for_assignment(
        "incidents.manage", {"_id": 0, "id": 1, "full_name": 1},
        incident.get("site_id"), incident.get("project_id"), session=session,
    )
    return sorted(managers, key=lambda row: (row.get("full_name") or "").casefold())


@api.post("/incidents")
async def create_incident(body: IncidentIn, user=Depends(get_current_user)):
    key = {"user_id": user["id"], "request_id": str(body.request_id)}
    digest = hashlib.sha256(body.model_dump_json().encode()).hexdigest()

    async def existing_report():
        replay_projection = {field: 0 for field in _GUARD_INCIDENT if field != "request_digest"}
        record = await db.incidents.find_one(key, replay_projection)
        if record and record.pop("request_digest", None) != digest:
            raise HTTPException(409, "This submission ID has already been used for a different report.")
        return protect_sos_details(record) if record else None

    # A retry after clock-out must still find the original assignment and evidence.
    existing = await existing_report()
    if existing:
        return existing
    active_timeclock = await db.timeclock.find_one(
        {"user_id": user["id"], "clock_out": None},
        {"_id": 0, "site_id": 1, "project_id": 1},
    )
    active_site_id = (active_timeclock or {}).get("site_id")
    if body.site_id and body.site_id != active_site_id:
        raise HTTPException(403, "The incident site does not match your active assignment")
    photo_bytes = [decode_image_base64(photo) for photo in body.photos]
    if any(photo is None for photo in photo_bytes):
        raise HTTPException(400, "Incident photos must be valid JPEG, PNG, WebP, or HEIC images")
    await asyncio.gather(*(
        scan_upload_or_reject(f"incident-photo-{index + 1}", photo)
        for index, photo in enumerate(photo_bytes) if photo is not None
    ))
    incident_id = str(uuid.uuid4())
    stored_photos: list[dict] = []
    try:
        for photo in photo_bytes:
            if photo is not None:
                stored_photos.append(await store_private_image(f"incidents/{incident_id}", photo))
    except Exception:
        await asyncio.gather(
            *(storage.delete(photo["storage_key"]) for photo in stored_photos),
            return_exceptions=True,
        )
        raise
    attested_at = iso(now_utc())
    inc = {
        "id": incident_id,
        "user_id": user["id"],
        "user_name": user["full_name"],
        "type": body.type,
        "site_id": active_site_id,
        "project_id": (active_timeclock or {}).get("project_id"),
        "description": body.description,
        "severity": body.severity,
        "witness_name": body.witness_name,
        "witness_contact": body.witness_contact,
        "photo_media": stored_photos,
        "photo_count": len(stored_photos),
        "attestation": {
            "statement": "I certify that this incident report is complete and accurate to the best of my knowledge.",
            "user_id": user["id"],
            "user_name": user["full_name"],
            "attested_at": attested_at,
        },
        "status": "submitted",
        "created_at": attested_at,
    }
    try:
        await db.incidents.insert_one({**inc, **key, "request_digest": digest})
    except DuplicateKeyError:
        await asyncio.gather(
            *(storage.delete(photo["storage_key"]) for photo in stored_photos),
            return_exceptions=True,
        )
        existing = await existing_report()
        if existing:
            return existing
        raise
    inc.pop("photo_media", None)
    return inc


@api.get("/incidents")
async def list_incidents(user=Depends(get_current_user), limit: InboxLimit = 50,
                         before: InboxCursor = None):
    items, cursor = await inbox.page(
        db.incidents, {"user_id": user["id"]}, "created_at", limit, before,
        {**_GUARD_INCIDENT, "witness_name": 0, "witness_contact": 0},
    )
    for item in items:
        protect_sos_details(item)
        item["audit_trail"] = (item.get("audit_trail") or [])[-1:]
    return {"incidents": items, "next_cursor": cursor}


@api.get("/incidents/{inc_id}/photos/{photo_id}")
async def get_incident_photo(inc_id: str, photo_id: str, user=Depends(get_current_user)):
    query: dict = {"id": inc_id}
    if user.get("role") == "admin":
        enforce_manager_permission(user, "incidents.manage")
    else:
        query["user_id"] = user["id"]
    incident = await db.incidents.find_one(query, {"_id": 0})
    if not incident:
        raise HTTPException(404, "Incident not found")
    if user.get("role") == "admin":
        await require_manager_record_access(
            user, incident.get("site_id"), incident.get("project_id"), allow_unassigned=True,
        )
    media = next((item for item in incident.get("photo_media", []) if item.get("id") == photo_id), None)
    if not media:
        raise HTTPException(404, "Incident photo not found")
    extension = mimetypes.guess_extension(media.get("content_type") or "") or ".img"
    return await private_media_response(media, f"incident-{inc_id}-{photo_id}{extension}")


# ============================================================
# PAYROLL
# ============================================================
@api.get("/payroll")
async def payroll(user=Depends(get_current_user), limit: InboxLimit = 50, before: InboxCursor = None):
    audience = {"user_id": user["id"], "status": {"$ne": "cancelled"}}
    periods, cursor = await inbox.page(db.payroll, audience, "period_end", limit, before, GUARD_SUMMARY)
    periods = [guard_period(period) for period in periods]
    current = periods[0] if periods else None
    if before:
        current = guard_period(await db.payroll.find_one(
            audience, GUARD_SUMMARY, sort=[("period_end", -1), ("id", -1)]))
    totals = await db.payroll.aggregate([
        {"$match": audience},
        {"$group": {"_id": None, "gross": {"$sum": "$gross"}, "hours": {"$sum": {"$add": [
            {"$ifNull": ["$hours_regular", "$hours_worked", 0]}, {"$ifNull": ["$hours_overtime", 0]},
        ]}}}},
    ]).to_list(1)
    amounts = totals[0] if totals else {"hours": 0, "gross": 0}
    return {"periods": periods, "current": current, "next_cursor": cursor,
            "total_hours": round(amounts["hours"], 2), "total_gross": round(amounts["gross"], 2)}


# ============================================================
# PROFILE
# ============================================================
@api.get("/profile")
async def profile(user=Depends(get_current_user)):
    equipment = await db.equipment.find({"user_id": user["id"]}, {"_id": 0}).to_list(20)
    return {"user": user, "equipment": equipment}


# ============================================================
# ONBOARDING
# ============================================================
ONBOARDING_STEPS = [
    "documents_uploaded",
    "sin_submitted",
    "direct_deposit_submitted",
    "emergency_contact_added",
    "agreements_signed",
]


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # The default error includes rejected input, which can be a payroll identifier.
    if request.url.path.startswith(("/api/onboarding/", "/api/control/agreements")):
        return JSONResponse(status_code=422, content={"detail": "Check the required onboarding fields."})
    return await request_validation_exception_handler(request, exc)


async def onboarding_guard(user=Depends(get_current_user)):
    if user.get("role") != "employee":
        raise HTTPException(403, "A guard account is required")
    return user


def onboarding_progress(user: dict, record: Optional[dict]) -> dict:
    status = {step: bool((record or {}).get(step)) for step in ONBOARDING_STEPS}
    if user.get("emergency_contact"):
        status["emergency_contact_added"] = True
    completed = sum(status.values())
    total = len(status)
    return {"status": status, "completed": completed, "total": total, "percent": completed * 100 // total}


async def save_onboarding_step(user, step, *, fields=None, unset=None, document=None, agreement=None):
    """Save a step and its account projection together, including out-of-order finishes."""
    async def save(session):
        # Competing devices must take a fresh snapshot before computing the final step.
        guard = await db.users.find_one_and_update(
            {"id": user["id"], "role": "employee", "access_status": {"$in": ["active", None]}},
            {"$inc": {"onboarding_revision": 1}},
            projection={"_id": 0, "id": 1, "full_name": 1, "emergency_contact": 1, "onboarding_complete": 1},
            return_document=ReturnDocument.AFTER, session=session,
        )
        if guard is None:
            raise HTTPException(403, "Guard access is unavailable")
        query = {"user_id": user["id"]}
        record = await db.onboarding.find_one(query, session=session)
        progress = onboarding_progress(guard, record)
        previous = (record or {}).get("agreement_receipt")
        if agreement and previous and (agreement.revision != previous["revision"] or agreement.digest != previous["digest"]):
            raise HTTPException(409, "An agreement was already signed. Reopen this step to see the receipt.")
        if progress["status"][step] and (not agreement or previous):
            # A retry after a lost response must not duplicate a document or overwrite payroll data.
            return progress

        now = iso(now_utc())
        changes = {step: True, "updated_at": now, f"submitted_at.{step}": now}
        if agreement:
            if progress["status"][step]:
                changes["legacy_agreement_at"] = record.get("submitted_at", {}).get(step)
            changes["agreement_receipt"] = await agreements.accept(db, agreement, guard, COMPANY["name"], now, session)
        if document:
            await db.wallet_documents.insert_one(dict(document), session=session)
        update = {"$set": dict(fields or {})}
        if unset:
            update["$unset"] = {unset: ""}
        progress["status"][step] = True
        progress = onboarding_progress(guard, progress["status"])
        if progress["completed"] == progress["total"]:
            update["$set"]["onboarding_complete"] = True
        if update["$set"]:
            await db.users.update_one({"id": user["id"]}, update, session=session)
        await db.onboarding.update_one(query, {"$set": changes}, upsert=True, session=session)
        return progress

    return await schedules.run(save)


@api.get("/onboarding/status")
async def onboarding_status(user=Depends(onboarding_guard)):
    return onboarding_progress(user, await db.onboarding.find_one({"user_id": user["id"]}))


@api.post("/onboarding/documents", status_code=201)
async def onboarding_documents(body: OnboardingDocIn, user=Depends(onboarding_guard)):
    try:
        if date.fromisoformat(body.expiry).isoformat() != body.expiry:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "Expiry must be a valid date in YYYY-MM-DD format")
    attachment_url = body.attachment_url
    if attachment_url:
        attachment = await _validate_post_attachments([{"url": attachment_url}], user["id"])
        attachment_url = attachment[0]["url"]
    doc = {
        "id": str(uuid.uuid4()), "user_id": user["id"], "type": body.type, "name": body.name,
        "number": body.number, "expiry": body.expiry, "status": _compliance_status(body.expiry),
        "attachment_url": attachment_url, "created_at": iso(now_utc()),
    }
    return await save_onboarding_step(user, "documents_uploaded", document=doc)


@api.post("/onboarding/sin", status_code=201)
async def onboarding_sin(body: OnboardingSINIn, user=Depends(onboarding_guard)):
    normalized = re.sub(r"[ -]", "", body.sin)
    if not re.fullmatch(r"[0-9]{9}", normalized):
        raise HTTPException(400, "SIN must contain exactly 9 digits")
    return await save_onboarding_step(user, "sin_submitted", fields={
        "sin_encrypted": encrypt_private_value(normalized), "sin_last4": normalized[-4:],
    }, unset="sin")


@api.post("/onboarding/direct-deposit", status_code=201)
async def onboarding_direct_deposit(body: OnboardingDirectDepositIn, user=Depends(onboarding_guard)):
    if not (re.fullmatch(r"[0-9]{3}", body.institution) and re.fullmatch(r"[0-9]{5}", body.transit)
            and re.fullmatch(r"[0-9]{1,20}", body.account)):
        raise HTTPException(422, "Enter a 3-digit institution, 5-digit transit and numeric account number.")
    return await save_onboarding_step(user, "direct_deposit_submitted", fields={
        "direct_deposit_encrypted": encrypt_private_value(json.dumps(body.model_dump(), separators=(",", ":"))),
        "direct_deposit_last4": body.account[-4:],
    }, unset="direct_deposit")


@api.post("/onboarding/emergency-contact", status_code=201)
async def onboarding_emergency_contact(body: OnboardingEmergencyContactIn, user=Depends(onboarding_guard)):
    return await save_onboarding_step(user, "emergency_contact_added", fields={"emergency_contact": body.model_dump()})


@api.get("/onboarding/agreements")
async def onboarding_agreement_copy(user=Depends(onboarding_guard)):
    return await agreements.guard_copy(db, user, COMPANY["name"])


@api.post("/onboarding/agreements", status_code=201)
async def onboarding_agreements(body: OnboardingAgreementsIn, user=Depends(onboarding_guard)):
    if not body.signed:
        raise HTTPException(400, "Agreements must be signed")
    return await save_onboarding_step(user, "agreements_signed", agreement=body)


# ============================================================
# PUSH NOTIFICATIONS
# ============================================================
@api.post("/register-push", status_code=201)
async def register_push(request: Request, body: RegisterPushIn, user=Depends(get_current_user)):
    session = getattr(request.state, "employee_session", None)
    if not session or (body.user_id and body.user_id != user["id"]):
        raise HTTPException(403, "Push registration requires the current employee session")
    if not re.fullmatch(r"(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]", body.device_token):
        raise HTTPException(400, "Invalid Expo push token")
    device_id = hashlib.sha256(body.device_token.encode()).hexdigest()
    scope = {"user_id": user["id"], "family_id": session}
    registration = str(uuid.uuid4())

    async def register(transaction):
        # Conflict with a concurrent logout instead of reinstating an old owner
        # after a shared device was handed to a different guard.
        active = await db.refresh_tokens.update_one(
            {**scope, "expires_at": {"$gt": now_utc()}, "revoked_at": None},
            {"$set": {"push_registration": registration}}, session=transaction,
        )
        if not active.matched_count:
            raise HTTPException(401, "Employee session has expired or was revoked")
        await db.push_devices.update_one(
            {"_id": device_id},
            {"$set": {
                **scope, "registration_id": registration,
                "device_token": body.device_token, "platform": body.platform,
                "expires_at": now_utc() + timedelta(days=REFRESH_TOKEN_DAYS),
            }},
            upsert=True, session=transaction,
        )
        await db.push_devices.delete_many({**scope, "_id": {"$ne": device_id}}, session=transaction)

    await schedules.run(register)
    return {"status": "registered"}


@api.delete("/register-push", status_code=204)
async def unregister_push(request: Request, user=Depends(get_current_user)):
    session = getattr(request.state, "employee_session", None)
    if not session:
        raise HTTPException(403, "Employee session required")
    await db.push_devices.delete_many({"user_id": user["id"], "family_id": session})



# ============================================================
# ADMIN — Dependency & Models
# ============================================================

async def require_control_panel(request: Request):
    supplied_key = request.headers.get("x-disptchr-control-key", "")
    if not CONTROL_PANEL_API_KEY:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Control panel integration is not configured")
    if not supplied_key or not hmac.compare_digest(supplied_key, CONTROL_PANEL_API_KEY):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid control panel credentials")
    if request.method == "POST" and request.url.path.endswith("/control/attachments"):
        length = request.headers.get("content-length", "")
        if not length.isdigit():
            raise HTTPException(411, "Attachment uploads require Content-Length")
        if int(length) > MAX_UPLOAD_BYTES + 65536:
            raise HTTPException(413, "Each attachment must be 10 MB or smaller")

    signature = request.headers.get("x-disptchr-signature", "")
    timestamp_text = request.headers.get("x-disptchr-timestamp", "")
    nonce = request.headers.get("x-disptchr-nonce", "")
    supplied_body_digest = request.headers.get("x-disptchr-body-sha256", "")
    actor_id = request.headers.get("x-disptchr-actor-id", "control-panel-service").strip()[:120]
    actor_name = request.headers.get("x-disptchr-actor-name", "Ds Panel").strip()[:360]

    if not all((signature, timestamp_text, nonce, supplied_body_digest)):
        if IS_HOSTED or request.url.path.startswith(("/api/control/notification-failures", "/api/control/schedule/")):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Signed control request required")
    else:
        try:
            timestamp_value = int(timestamp_text)
        except ValueError as exc:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid control request timestamp") from exc
        current_timestamp = int(time.time())
        if abs(current_timestamp - timestamp_value) > 60:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Expired control request")
        if not re.fullmatch(r"[A-Za-z0-9-]{20,80}", nonce):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid control request nonce")

        body_digest = hashlib.sha256(await request.body()).hexdigest()
        if not hmac.compare_digest(body_digest, supplied_body_digest):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid control request body")
        canonical = "\n".join((
            request.method.upper(), request.url.path, timestamp_text, nonce,
            body_digest, actor_id, actor_name,
        ))
        expected_signature = hmac.new(
            CONTROL_PANEL_API_KEY.encode("utf-8"),
            canonical.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected_signature):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid control request signature")
        try:
            await db.control_request_nonces.insert_one({
                "nonce": nonce,
                "expires_at": now_utc() + timedelta(minutes=5),
            })
        except DuplicateKeyError as exc:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Control request replay rejected") from exc
    return {
        "id": actor_id,
        "name": unquote(actor_name)[:120],
    }


@api.get("/organization")
async def public_organization():
    """Display-only public values for the two workforce sign-in screens."""
    return COMPANY


async def require_review_actor(actor=Depends(require_control_panel)):
    if not actor["id"] or actor["id"] == "control-panel-service" or not actor["name"]:
        raise HTTPException(403, "A signed director identity is required")
    return actor


@api.post("/control/notification-failures/directory")
async def notification_failures(body: notification_reviews.Directory, _actor=Depends(require_review_actor)):
    return await schedules.run(lambda session: notification_reviews.directory(db, body, session))


@api.post("/control/notification-failures/{job_id}/review")
async def review_notification_failure(job_id: uuid.UUID, body: notification_reviews.Decision,
                                      actor=Depends(require_review_actor)):
    return await schedules.run(lambda session: notification_reviews.record(db, job_id, body, actor, session))


@api.get("/control/health")
async def control_health(_control_actor=Depends(require_control_panel)):
    await db.command("ping")
    return {"status": "ok", "organization": COMPANY, **IMAGE_RELEASE}


@api.get("/control/disposable-check")
async def control_disposable_check(_control_actor=Depends(require_control_panel)):
    """Let a signed test runner confirm isolation without granting database access."""
    if not DB_NAME.startswith("disptchr_e2e_") or os.getenv("DISPTCHR_DISPOSABLE_STAGING") != "1":
        raise HTTPException(404, "Disposable staging is disabled")
    # The signed request itself creates a nonce. Health and background workers
    # may also have written housekeeping records before the first test.
    for name in await db.list_collection_names():
        if name in {"control_request_nonces", "worker_health"} or name.startswith("system."):
            continue
        if await db[name].find_one({}, {"_id": 1}):
            raise HTTPException(409, "Staging must start with an empty disposable database")
    return {"disposable": True}


def manager_access_view(user: dict) -> dict:
    return {
        "id": user["id"],
        "email": user["email"],
        "full_name": user.get("full_name", ""),
        "phone": user.get("phone"),
        "status": user.get("access_status", "active"),
        "permissions": normalize_manager_permissions(user.get("manager_permissions")),
        "mfa_enabled": bool(user.get("mfa_enabled")),
        "created_at": user.get("created_at"),
        "access_updated_at": user.get("access_updated_at"),
        "access_revision": user.get("access_revision", 0),
    }


def employee_access_view(user: dict) -> dict:
    return {
        "id": user["id"],
        "email": user["email"],
        "full_name": user.get("full_name", ""),
        "phone": user.get("phone"),
        "status": user.get("access_status", "active"),
        "employee_number": user.get("employee_number"),
        "licence_number": user.get("licence_number"),
        "licence_expiry": user.get("licence_expiry"),
        "employment_status": user.get("employment_status", "Employee"),
        "onboarding_complete": bool(user.get("onboarding_complete")),
        "created_at": user.get("created_at"),
        "access_updated_at": user.get("access_updated_at"),
        "access_revision": user.get("access_revision", 0),
    }


class ControlManagerCreateIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    full_name: str = Field(min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=40)
    status: Literal["active", "disabled"] = "active"
    permissions: List[str] = Field(default_factory=list)


class AccessChange(BaseModel):
    model_config = {"extra": "forbid"}
    expected_revision: int = Field(strict=True, ge=0, le=9007199254740991)


class ControlManagerUpdateIn(AccessChange):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=40)
    status: Optional[Literal["active", "disabled"]] = None
    permissions: Optional[List[str]] = None


class ControlManagerPasswordResetIn(AccessChange):
    new_password: str = Field(min_length=12, max_length=128)


class ControlEmployeeCreateIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    full_name: str = Field(min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=40)
    employee_number: Optional[str] = Field(default=None, max_length=40)
    licence_number: Optional[str] = Field(default=None, max_length=80)
    licence_expiry: OptionalExpiry = None
    employment_status: str = Field(default="Employee", min_length=2, max_length=80)
    status: Literal["active", "disabled"] = "active"


class ControlEmployeeUpdateIn(AccessChange):
    status: Literal["active", "disabled"]


class ControlEmployeePasswordResetIn(AccessChange):
    new_password: str = Field(min_length=12, max_length=128)


class ControlSiteCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    client_name: Optional[str] = Field(default=None, max_length=200)
    address: str = Field(min_length=1, max_length=500)
    city: Optional[str] = Field(default=None, max_length=120)
    province: Optional[str] = Field(default=None, max_length=120)
    postal_code: Optional[str] = Field(default=None, max_length=30)
    country: str = Field(default="CA", min_length=2, max_length=80)
    place_id: str = Field(min_length=3, max_length=500)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    supervisor: str = Field(min_length=1, max_length=200)
    supervisor_phone: str = Field(min_length=3, max_length=50)
    instructions: str = Field(default="", max_length=5000)
    geofence_radius_m: int = Field(default=150, ge=25, le=2_000)
    assignment_scope: Literal["all", "selected"] = "all"
    manager_ids: List[str] = Field(default_factory=list, max_length=500)
    active: bool = True


class ControlAssignmentUpdateIn(AccessChange):
    assignment_scope: Literal["all", "selected"]
    manager_ids: List[str] = Field(default_factory=list, max_length=500)
    active: bool = True
    status: Optional[Literal["planned", "active", "completed", "cancelled"]] = None


class ControlProjectCreateIn(BaseModel):
    site_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    code: Optional[str] = Field(default=None, max_length=80)
    client_name: Optional[str] = Field(default=None, max_length=200)
    assignment_type: Literal["one_time", "short_term", "recurring"] = "one_time"
    status: Literal["planned", "active", "completed", "cancelled"] = "planned"
    start_date: str = Field(min_length=10, max_length=10)
    end_date: str = Field(min_length=10, max_length=10)
    location_name: Optional[str] = Field(default=None, max_length=200)
    address: str = Field(min_length=1, max_length=500)
    city: Optional[str] = Field(default=None, max_length=120)
    province: Optional[str] = Field(default=None, max_length=120)
    postal_code: Optional[str] = Field(default=None, max_length=30)
    country: str = Field(default="CA", min_length=2, max_length=80)
    place_id: str = Field(min_length=3, max_length=500)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    geofence_radius_m: int = Field(default=150, ge=25, le=2_000)
    contact_name: Optional[str] = Field(default=None, max_length=200)
    contact_phone: Optional[str] = Field(default=None, max_length=50)
    instructions: str = Field(default="", max_length=5000)
    assignment_scope: Literal["all", "selected"] = "all"
    manager_ids: List[str] = Field(default_factory=list, max_length=500)
    active: bool = True


@api.get("/control/agreements")
async def agreement_settings(_actor=Depends(require_control_panel)):
    return await agreements.settings(db)


@api.post("/control/agreements", status_code=201)
async def publish_agreements(body: agreements.Publication, actor=Depends(require_control_panel)):
    return await agreements.publish(db, body, actor, COMPANY["name"], iso(now_utc()))


async def create_account(account, actor, source):
    """Publish the account and its creation event in the same database commit."""
    manager = account["role"] == "admin"
    kind = "manager" if manager else "employee"
    account["access_revision"] = 0
    view = manager_access_view(account) if manager else employee_access_view(account)
    audit = {
        "id": str(uuid.uuid4()), "action": f"{kind}.created",
        f"{kind}_id": account["id"], f"{kind}_email": account["email"],
        "before": None, "after": view, "actor": actor, "source": source,
        "occurred_at": account["created_at"],
    }
    if manager:
        audit.update(status=view["status"], permissions=view["permissions"])

    async def insert(session):
        try:
            await db.users.insert_one(dict(account), session=session)
        except DuplicateKeyError as exc:
            raise HTTPException(409, "Email already registered") from exc
        await db.access_audit.insert_one(dict(audit), session=session)
    await schedules.run(insert)
    return view


async def change_account(uid, role, revision, fields, action, actor, source):
    return await schedules.run(_account_write(uid, role, revision, fields, action, actor, source))


def _account_write(uid, role, revision, fields, action, actor, source):
    """Condition the write on the revision shown to the editor, including legacy accounts."""
    manager = role == "admin"
    kind = "manager" if manager else "employee"
    view = manager_access_view if manager else employee_access_view
    disable = fields.get("access_status") == "disabled"
    revoke = disable or "hashed_password" in fields or "mfa_secret_encrypted" in fields
    if not fields:
        raise HTTPException(400, "No fields to update")
    change = dict(fields)
    if revoke:
        change["password_version"] = str(uuid.uuid4())

    async def commit(session):
        now = iso(now_utc())
        match = {"id": uid, "role": role}
        if revision == 0:
            match["$or"] = [{"access_revision": 0}, {"access_revision": {"$exists": False}}]
        else:
            match["access_revision"] = revision
        original = await db.users.find_one_and_update(
            match,
            {"$set": {**change, "access_updated_at": now}, "$inc": {"access_revision": 1}},
            projection=SENSITIVE_USER_PROJECTION, return_document=ReturnDocument.BEFORE, session=session,
        )
        if not original:
            if not await db.users.find_one({"id": uid, "role": role}, {"_id": 1}, session=session):
                raise HTTPException(404, f"{kind.title()} account not found")
            raise HTTPException(409, "This account changed. Reload and review the latest details before saving.")
        if revoke:
            await db.password_resets.delete_many({"user_id": uid}, session=session)
            if manager:
                await db.manager_sessions.delete_many({"user_id": uid}, session=session)
            else:
                await db.refresh_tokens.update_many(
                    {"user_id": uid, "revoked_at": None},
                    {"$set": {"revoked_at": now, "revoke_reason": "account_disabled" if disable else "password_reset"}},
                    session=session,
                )
                await db.push_devices.delete_many({"user_id": uid}, session=session)
        updated = await db.users.find_one({"id": uid, "role": role}, SENSITIVE_USER_PROJECTION, session=session)
        audit = {
            "id": str(uuid.uuid4()), "action": action, f"{kind}_id": uid, f"{kind}_email": original["email"],
            "actor": actor, "source": source, "occurred_at": now,
            "before": view(original), "after": view(updated),
        }
        if manager and action == "manager.access_updated":
            audit["changes"] = {k: v for k, v in fields.items()
                                if k in {"access_status", "manager_permissions", "full_name", "phone"}}
        if source == "manager-portal":
            audit["guard_id"] = uid
            audit["edited_fields"] = sorted(k for k in fields if k != "hashed_password")
        await db.access_audit.insert_one(audit, session=session)
        return updated

    return commit


class GridAccountChange(AccessChange):
    manager_id: uuid.UUID
    permissions: List[str] = Field(max_length=50)
    status: Literal["active", "disabled"]


class GridRequest(BaseModel):
    model_config = {"extra": "forbid"}
    changes: List[GridAccountChange] = Field(min_length=1, max_length=50)


@api.post("/control/managers/access-grid")
async def control_access_grid(body: GridRequest, actor=Depends(require_control_panel)):
    # Reject invalid requests before starting any account or session updates.
    if len({row.manager_id for row in body.changes}) != len(body.changes):
        raise HTTPException(422, "Each manager must appear once per review.")
    writes = []
    for row in sorted(body.changes, key=lambda item: item.manager_id):
        permissions = normalize_manager_permissions(row.permissions)
        if len(permissions) != len(row.permissions):
            raise HTTPException(422, "The tool list changed. Reload before reviewing access.")
        writes.append(_account_write(
            str(row.manager_id), "admin", row.expected_revision,
            {"manager_permissions": permissions, "access_status": row.status},
            "manager.access_updated", actor, "disptchr-panel",
        ))

    async def commit(session):
        # The local standalone MongoDB fallback cannot roll back a batch.
        if session is None and len(writes) > 1:
            raise HTTPException(409, "This installation supports saving one manager at a time.")
        return {"managers": [manager_access_view(await write(session)) for write in writes]}

    return await schedules.run(commit)


@api.get("/control/managers")
async def control_list_managers(_control_actor=Depends(require_control_panel)):
    # The access editor and site assignment picker require the complete catalogue.
    managers = await db.users.find(
        {"role": "admin"},
        {"_id": 0, "id": 1, "email": 1, "full_name": 1, "phone": 1, "access_status": 1,
         "manager_permissions": 1, "mfa_enabled": 1, "created_at": 1, "access_updated_at": 1, "access_revision": 1},
    ).sort([("full_name", 1), ("id", 1)]).to_list(None)
    return {
        "managers": [manager_access_view(manager) for manager in managers],
        "permission_catalog": MANAGER_PERMISSION_CATALOG,
    }


@api.post("/control/managers", status_code=201)
async def control_create_manager(body: ControlManagerCreateIn, control_actor=Depends(require_control_panel)):
    email = body.email.lower()
    if await db.users.find_one({"email": email}):
        raise HTTPException(400, "Email already registered")
    mfa_fields, mfa_setup = _manager_mfa_setup(email)
    manager = {
        "id": str(uuid.uuid4()),
        "email": email,
        "hashed_password": await asyncio.to_thread(hash_password, body.password),
        "full_name": body.full_name.strip(),
        "phone": body.phone,
        "role": "admin",
        "access_status": body.status,
        "manager_permissions": normalize_manager_permissions(body.permissions),
        "employee_number": generated_employee_number("admin"),
        "licence_number": None,
        "licence_expiry": None,
        "certifications": [],
        "employment_status": "Management",
        "photo_url": None,
        "emergency_contact": None,
        "onboarding_complete": True,
        "created_at": iso(now_utc()),
        "access_updated_at": iso(now_utc()),
        **mfa_fields,
    }
    view = await create_account(manager, control_actor, "disptchr-panel")
    return {**view, "mfa_setup": mfa_setup}


@api.get("/control/employees")
async def control_list_employees(_control_actor=Depends(require_control_panel)):
    employees = await db.users.find(
        {"role": "employee"}, SENSITIVE_USER_PROJECTION
    ).sort("full_name", 1).to_list(2000)
    return {"employees": [employee_access_view(employee) for employee in employees]}


class GuardDirectoryRequest(BaseModel):
    query: str = Field(default="", max_length=120)
    page: int = Field(default=1, ge=1, le=1_000_000, strict=True)
    size: int = Field(default=50, ge=1, le=100, strict=True)


def _employee_search(query: str) -> dict:
    # Keep employee identifiers in the request body and out of access logs.
    criteria = {"role": "employee"}
    query = query.strip()
    if query:
        criteria["$or"] = [
            {field: {"$regex": re.escape(query), "$options": "i"}}
            for field in ("full_name", "employee_number", "email", "licence_number")
        ]
    return criteria


def coverage_period(now):
    # Open clocks still need review after their planned end. Compare instants
    # for legacy shifts with explicit offsets, using a coarse indexed bound.
    return {"$or": [
        {"status": "active"},
        {"status": "scheduled", "end": {"$gte": (now.date() - timedelta(days=1)).isoformat()},
         "$expr": {"$gt": [{"$convert": {"input": "$end", "to": "date", "onError": None}}, now]}},
    ]}


async def coverage_counts(scope, now, *, unavailable_only):
    group = {"_id": "$user_id", "count": {"$sum": 1}}
    if not unavailable_only:
        group["first"] = {"$min": {"$convert": {"input": "$start", "to": "date", "onError": None}}}
    pipeline = [
        {"$match": {"$and": [scope, coverage_period(now)]}},
        {"$group": group},
    ]
    if unavailable_only:
        # Group within the manager's locations first. Return no account details.
        pipeline.extend([
            {"$lookup": {"from": "users", "localField": "_id", "foreignField": "id",
                         "pipeline": [{"$match": {"role": "employee", "access_status": {"$in": ["active", None]}}},
                                      {"$project": {"_id": 1}}], "as": "eligible"}},
            {"$match": {"eligible.0": {"$exists": False}}},
        ])
    return {r["_id"]: r async for r in db.shifts.aggregate(pipeline)}


def flag_coverage(shift, now, *, recorded):
    if shift["status"] == "active":
        shift["coverage_action"] = "timeclock" if recorded else "check_status"
    elif shift["status"] == "scheduled" and parse_datetime_utc(shift["end"]) > now:
        shift["coverage_action"] = "timeclock" if recorded else "reassign"


async def employee_access_rows(rows):
    if not rows:
        return []
    counts = await coverage_counts({"user_id": {"$in": [r["id"] for r in rows]}}, now_utc(), unavailable_only=False)
    result = []
    for row in rows:
        employee = employee_access_view(row)
        if stats := counts.get(row["id"]):
            employee["coverage_count"] = stats["count"]
            if first := stats.get("first"):
                # Motor returns UTC datetimes without tzinfo by default.
                employee["coverage_date"] = first.replace(tzinfo=timezone.utc).astimezone(SCHEDULE_ZONE).date().isoformat()
        result.append(employee)
    return result


@api.post("/control/employees/directory")
async def control_employee_directory(body: GuardDirectoryRequest, _control_actor=Depends(require_control_panel)):
    cursor = db.users.find(_employee_search(body.query), SENSITIVE_USER_PROJECTION).sort([("full_name", 1), ("id", 1)])
    rows = await cursor.skip((body.page - 1) * body.size).to_list(body.size + 1)
    return {
        "employees": await employee_access_rows(rows[:body.size]),
        "page": body.page,
        "has_more": len(rows) > body.size,
    }


@api.get("/control/employees/{employee_id}")
async def control_employee_detail(employee_id: uuid.UUID, _control_actor=Depends(require_control_panel)):
    row = await db.users.find_one({"role": "employee", "id": str(employee_id)}, SENSITIVE_USER_PROJECTION)
    if not row:
        raise HTTPException(404, "Employee account not found")
    return (await employee_access_rows([row]))[0]


@api.post("/control/employees", status_code=201)
async def control_create_employee(body: ControlEmployeeCreateIn, control_actor=Depends(require_control_panel)):
    email = body.email.lower()
    if await db.users.find_one({"email": email}):
        raise HTTPException(400, "Email already registered")
    employee = {
        "id": str(uuid.uuid4()),
        "email": email,
        "hashed_password": await asyncio.to_thread(hash_password, body.password),
        "full_name": body.full_name.strip(),
        "phone": body.phone,
        "role": "employee",
        "access_status": body.status,
        "employee_number": body.employee_number or generated_employee_number("employee"),
        "licence_number": body.licence_number,
        "licence_expiry": body.licence_expiry,
        "certifications": [],
        "employment_status": body.employment_status.strip(),
        "photo_url": None,
        "emergency_contact": None,
        "onboarding_complete": False,
        "created_at": iso(now_utc()),
        "access_updated_at": iso(now_utc()),
    }
    return await create_account(employee, control_actor, "ds-panel")


@api.patch("/control/employees/{employee_id}")
async def control_update_employee(
    employee_id: str,
    body: ControlEmployeeUpdateIn,
    control_actor=Depends(require_control_panel),
):
    updated = await change_account(employee_id, "employee", body.expected_revision,
                                   {"access_status": body.status}, "employee.access_updated", control_actor, "ds-panel")
    return employee_access_view(updated)


@api.post("/control/employees/{employee_id}/reset-password")
async def control_reset_employee_password(
    employee_id: str,
    body: ControlEmployeePasswordResetIn,
    control_actor=Depends(require_control_panel),
):
    password_hash = await asyncio.to_thread(hash_password, body.new_password)
    await change_account(employee_id, "employee", body.expected_revision, {"hashed_password": password_hash},
                         "employee.password_reset", control_actor, "ds-panel")
    return {"status": "password_reset"}


@api.post("/control/managers/{manager_id}/reset-mfa")
async def control_reset_manager_mfa(manager_id: str, body: AccessChange, control_actor=Depends(require_control_panel)):
    manager = await db.users.find_one({"id": manager_id, "role": "admin"})
    if not manager:
        raise HTTPException(404, "Manager not found")
    mfa_fields, mfa_setup = _manager_mfa_setup(manager["email"])
    updated = await change_account(manager_id, "admin", body.expected_revision, mfa_fields,
                                   "manager.mfa_reset", control_actor, "disptchr-panel")
    return {**manager_access_view(updated), "mfa_setup": mfa_setup}


@api.post("/control/managers/{manager_id}/reset-password")
async def control_reset_manager_password(
    manager_id: str,
    body: ControlManagerPasswordResetIn,
    control_actor=Depends(require_control_panel),
):
    password_hash = await asyncio.to_thread(hash_password, body.new_password)
    await change_account(manager_id, "admin", body.expected_revision, {"hashed_password": password_hash},
                         "manager.password_reset", control_actor, "disptchr-panel")
    return {"status": "password_reset"}


@api.patch("/control/managers/{manager_id}")
async def control_update_manager(
    manager_id: str,
    body: ControlManagerUpdateIn,
    control_actor=Depends(require_control_panel),
):
    update = body.model_dump(exclude_none=True, exclude={"expected_revision"})
    if "full_name" in update:
        update["full_name"] = update["full_name"].strip()
    if "status" in update:
        update["access_status"] = update.pop("status")
    if "permissions" in update:
        update["manager_permissions"] = normalize_manager_permissions(update.pop("permissions"))
    updated = await change_account(manager_id, "admin", body.expected_revision, update,
                                   "manager.access_updated", control_actor, "disptchr-panel")
    return manager_access_view(updated)


@api.get("/control/sites")
async def control_list_sites(_control_actor=Depends(require_control_panel)):
    sites = await db.sites.find({}, {"_id": 0}).sort("name", 1).to_list(1000)
    projects = await db.projects.find({}, {"_id": 0}).sort([("site_id", 1), ("name", 1)]).to_list(2000)
    await add_assignment_attachments(sites, "site")
    await add_assignment_attachments(projects, "project")
    return {"sites": sites, "projects": projects}


def _affected_managers(before, after):
    """Only invalidate location data for managers whose view changed."""
    old_all = before is not None and before.get("assignment_scope", "all") == "all"
    new_all = after["assignment_scope"] == "all"
    old_ids = set((before or {}).get("manager_ids") or [])
    new_ids = set(after["manager_ids"])
    changed = (before is None or before.get("active", True) != after["active"]
               or before.get("status") != after.get("status"))
    if changed:
        # A scheduling status change also affects managers who retain access.
        return {} if old_all or new_all else {"id": {"$in": sorted(old_ids | new_ids)}}
    if old_all != new_all:
        return {"id": {"$nin": sorted(new_ids if old_all else old_ids)}}
    return {"id": {"$in": [] if old_all else sorted(old_ids ^ new_ids)}}


async def _save_location(kind, body, actor, record_id=None):
    collection = db.sites if kind == "site" else db.projects
    creating = record_id is None
    location_id = str(uuid.uuid4()) if creating else record_id

    async def change(session):
        manager_ids = await validate_control_manager_assignment(body.assignment_scope, body.manager_ids, session=session)
        now = iso(now_utc())
        if creating:
            if kind == "project" and body.site_id and not await db.sites.find_one(
                {"id": body.site_id}, {"_id": 1}, session=session,
            ):
                raise HTTPException(404, "Parent site not found")
            before = None
            after = {
                **body.model_dump(), "id": location_id, "manager_ids": manager_ids, "assignment_revision": 0,
                "created_at": now, "updated_at": now, "created_by": actor["id"],
            }
            await collection.insert_one(dict(after), session=session)
        else:
            revision = body.expected_revision
            match = {"id": location_id, "assignment_revision": revision}
            if revision == 0:
                # Sites and assignments created before revisions start at zero.
                match["assignment_revision"] = {"$in": [0, None]}
            fields = {
                "assignment_scope": body.assignment_scope, "manager_ids": manager_ids,
                "active": body.active, "updated_at": now, "assignment_revision": revision + 1,
            }
            if kind == "project" and body.status:
                fields["status"] = body.status
            before = await collection.find_one_and_update(
                match, {"$set": fields}, projection={"_id": 0}, return_document=ReturnDocument.BEFORE, session=session,
            )
            if before is None:
                if not await collection.find_one({"id": location_id}, {"_id": 1}, session=session):
                    raise HTTPException(404, f"{kind.title()} not found")
                raise HTTPException(409, "Access changed while you were editing. Reload to review the latest settings.")
            after = {**before, **fields}
        await db.users.update_many(
            {"role": "admin", **_affected_managers(before, after)},
            {"$inc": {"work_locations_revision": 1}}, session=session,
        )
        await db.access_audit.insert_one({
            "id": str(uuid.uuid4()), "action": f"{kind}.created" if creating else f"{kind}.assignment_updated",
            "site_id": location_id if kind == "site" else after.get("site_id"),
            **({"project_id": location_id} if kind == "project" else {}),
            **({"before": before} if before is not None else {}),
            "after": after, "actor": actor, "source": "disptchr-panel", "occurred_at": now,
        }, session=session)
        return after

    return await schedules.run(change)


@api.post("/control/sites", status_code=201)
async def control_create_site(body: ControlSiteCreateIn, control_actor=Depends(require_control_panel)):
    return await _save_location("site", body, control_actor)


@api.patch("/control/sites/{site_id}")
async def control_update_site_assignment(
    site_id: str, body: ControlAssignmentUpdateIn, control_actor=Depends(require_control_panel),
):
    return await _save_location("site", body, control_actor, site_id)


@api.post("/control/projects", status_code=201)
async def control_create_project(body: ControlProjectCreateIn, control_actor=Depends(require_control_panel)):
    try:
        start_date = date.fromisoformat(body.start_date)
        end_date = date.fromisoformat(body.end_date)
    except ValueError as exc:
        raise HTTPException(422, "Assignment dates must use YYYY-MM-DD") from exc
    if end_date < start_date:
        raise HTTPException(422, "Assignment end date cannot be before its start date")
    return await _save_location("project", body, control_actor)


@api.patch("/control/projects/{project_id}")
async def control_update_project_assignment(
    project_id: str, body: ControlAssignmentUpdateIn, control_actor=Depends(require_control_panel),
):
    return await _save_location("project", body, control_actor, project_id)


@api.post("/control/attachments", status_code=201)
async def control_upload_assignment_attachment(
    request: Request,
    control_actor=Depends(require_control_panel),
):
    # File/Form parameters would consume the stream before signature verification.
    # Parse only after the dependency has authenticated the exact multipart bytes.
    async with request.form(max_files=1, max_fields=2) as form:
        owner_type, owner_id, file = form.get("owner_type"), form.get("owner_id"), form.get("file")
        if owner_type not in ("site", "project") or not isinstance(owner_id, str) or not owner_id:
            raise HTTPException(422, "A site or project and owner ID are required")
        if not isinstance(file, MultipartFile):
            raise HTTPException(422, "An attachment is required")
        return await save_assignment_attachment(owner_type, owner_id, file, control_actor)


async def existing_assignment_attachment(identity: dict):
    existing = await db.site_project_attachments.find_one(
        identity, {"_id": 0, "deduplicated": 0}, sort=[("created_at", 1)])
    if existing:
        contents, _ = await storage.get(existing.pop("storage_key"))
        verify_file_bytes(contents, existing)
    return existing


async def save_assignment_attachment(owner_type: str, owner_id: str, file: MultipartFile, control_actor: dict):
    collection = db.sites if owner_type == "site" else db.projects
    if not await collection.find_one({"id": owner_id}, {"_id": 1}):
        raise HTTPException(404, f"{owner_type.title()} not found")
    allowed_types = {"application/pdf", "image/jpeg", "image/png", "image/webp"}
    if file.content_type not in allowed_types:
        raise HTTPException(400, "Use a PDF, PNG, JPEG, or WebP file")
    contents = await file.read(MAX_UPLOAD_BYTES + 1)
    if not contents:
        raise HTTPException(400, "The attachment is empty")
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Each attachment must be 10 MB or smaller")
    if not valid_site_attachment_signature(file.content_type, contents):
        raise HTTPException(400, "The attachment contents do not match its file type")
    await scan_upload_or_reject(Path(file.filename or "attachment").name, contents)
    identity = {"owner_type": owner_type, "owner_id": owner_id, "sha256": hashlib.sha256(contents).hexdigest()}
    existing = await existing_assignment_attachment(identity)
    if existing:
        return existing
    attachment_id = str(uuid.uuid4())
    original_name = Path(file.filename or "attachment").name[:240]
    extension = mimetypes.guess_extension(file.content_type) or ""
    storage_key = f"site-project-attachments/{owner_type}/{owner_id}/{attachment_id}{extension}"
    await storage.put(storage_key, contents, file.content_type)
    attachment = {
        **identity, "id": attachment_id, "deduplicated": True,
        "file_name": original_name, "content_type": file.content_type, "byte_size": len(contents),
        "storage_key": storage_key, "created_at": iso(now_utc()), "created_by": control_actor["id"],
    }
    try:
        await db.site_project_attachments.insert_one(attachment)
    except DuplicateKeyError:
        # A parallel upload won. Each attempt has its own random storage key.
        await storage.delete(storage_key)
        existing = await existing_assignment_attachment(identity)
        if existing:
            return existing
        raise
    except Exception:
        # A lost acknowledgement can follow a successful write.
        if not await db.site_project_attachments.find_one({"id": attachment_id}, {"_id": 1}):
            await storage.delete(storage_key)
        raise
    attachment.pop("_id", None)
    attachment.pop("deduplicated", None)
    attachment.pop("storage_key", None)
    return attachment


@api.get("/control/attachments/{attachment_id}")
async def control_download_assignment_attachment(attachment_id: str, _control_actor=Depends(require_control_panel)):
    attachment = await db.site_project_attachments.find_one({"id": attachment_id}, {"_id": 0})
    if not attachment:
        raise HTTPException(404, "Attachment not found")
    contents, _ = await storage.get(attachment["storage_key"])
    verify_file_bytes(contents, attachment)
    return Response(content=contents, media_type=attachment["content_type"], headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(attachment['file_name'])}",
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })


async def require_admin(request: Request, user=Depends(get_current_user)):
    if user.get("role") != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager access required")
    required_permission = required_manager_permission(request.url.path)
    if not required_permission:
        logger.error("Manager route has no permission mapping: %s", request.url.path)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager route is not assigned to an access level")
    enforce_manager_permission(user, required_permission)
    return user


@api.post("/admin/employee-badge/verify")
async def verify_employee_badge(body: BadgeVerifyIn, _admin=Depends(require_admin)):
    try:
        payload = jwt.decode(body.token, JWT_SECRET, algorithms=[JWT_ALGORITHM], audience="disptchr-manager")
        if payload.get("typ") != "employee_badge" or not payload.get("sub"):
            raise HTTPException(400, "Invalid employee badge")
    except jwt.ExpiredSignatureError:
        raise HTTPException(400, "Employee badge has expired")
    except jwt.PyJWTError as exc:
        raise HTTPException(400, "Invalid employee badge") from exc
    employee = await db.users.find_one({"id": payload["sub"], "role": "employee"}, SENSITIVE_USER_PROJECTION)
    if not employee or employee.get("access_status", "active") != "active":
        raise HTTPException(404, "Active employee not found")
    return {"valid": True, "employee": {
        "id": employee["id"], "full_name": employee.get("full_name"),
        "employee_number": employee.get("employee_number"),
        "licence_number": employee.get("licence_number"),
        "employment_status": employee.get("employment_status"),
    }}


class AdminCreateGuardIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    full_name: str
    phone: Optional[str] = None
    employee_number: Optional[str] = None
    licence_number: Optional[str] = None
    licence_expiry: OptionalExpiry = None
    certifications: List[str] = []
    employment_status: str = "Active - Full Time"


class AdminUpdateGuardIn(AccessChange):
    password: Optional[str] = Field(default=None, min_length=12, max_length=128)
    full_name: Optional[str] = None
    phone: Optional[str] = None
    employee_number: Optional[str] = None
    licence_number: Optional[str] = None
    licence_expiry: OptionalExpiry = None
    certifications: Optional[List[str]] = None
    employment_status: Optional[str] = None
    # Onboarding completion is derived exclusively from guard submissions.
    model_config = {"extra": "forbid"}


class AdminCreateSiteIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    client_name: Optional[str] = Field(default=None, max_length=200)
    address: str = Field(min_length=1, max_length=500)
    city: Optional[str] = Field(default=None, max_length=120)
    province: Optional[str] = Field(default=None, max_length=120)
    postal_code: Optional[str] = Field(default=None, max_length=30)
    country: str = Field(default="CA", min_length=2, max_length=80)
    place_id: Optional[str] = Field(default=None, max_length=500)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    supervisor: str = Field(min_length=1, max_length=200)
    supervisor_phone: str = Field(min_length=3, max_length=50)
    instructions: str = Field(default="", max_length=5000)
    geofence_radius_m: int = Field(default=150, ge=25, le=2_000)


class AdminUpdateSiteIn(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    client_name: Optional[str] = Field(default=None, max_length=200)
    address: Optional[str] = Field(default=None, min_length=1, max_length=500)
    city: Optional[str] = Field(default=None, max_length=120)
    province: Optional[str] = Field(default=None, max_length=120)
    postal_code: Optional[str] = Field(default=None, max_length=30)
    country: Optional[str] = Field(default=None, min_length=2, max_length=80)
    place_id: Optional[str] = Field(default=None, max_length=500)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    supervisor: Optional[str] = Field(default=None, min_length=1, max_length=200)
    supervisor_phone: Optional[str] = Field(default=None, min_length=3, max_length=50)
    instructions: Optional[str] = Field(default=None, max_length=5000)
    geofence_radius_m: Optional[int] = Field(default=None, ge=25, le=2_000)


class AdminCreateShiftIn(BaseModel):
    user_id: str = Field(min_length=1, max_length=100)
    site_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    project_id: Optional[str] = Field(default=None, max_length=100)
    start: str = Field(min_length=10, max_length=50)
    end: str = Field(min_length=10, max_length=50)
    role: str = Field(default="Patrol", min_length=1, max_length=100)
    pay_rate: float = Field(ge=0, le=1000, multiple_of=0.01)
    notes: Optional[str] = Field(default=None, max_length=2000)


class AdminUpdateShiftIn(ShiftRevisionIn):
    user_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    site_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    project_id: Optional[str] = Field(default=None, max_length=100)
    start: Optional[str] = Field(default=None, min_length=10, max_length=50)
    end: Optional[str] = Field(default=None, min_length=10, max_length=50)
    role: Optional[str] = Field(default=None, min_length=1, max_length=100)
    pay_rate: Optional[float] = Field(default=None, ge=0, le=1000, multiple_of=0.01)
    status: Optional[Literal["scheduled", "active", "completed", "cancelled"]] = None
    hours_worked: Optional[float] = Field(default=None, ge=0, le=24)
    notes: Optional[str] = Field(default=None, max_length=2000)


class AdminCreateOpenShiftIn(BaseModel):
    site_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    project_id: Optional[str] = Field(default=None, max_length=100)
    start: str = Field(min_length=10, max_length=50)
    end: str = Field(min_length=10, max_length=50)
    role: str = Field(default="Patrol", min_length=1, max_length=100)
    pay_rate: float = Field(ge=0, le=1000, multiple_of=0.01)
    spots_available: int = Field(default=1, ge=1, le=500)
    urgent: bool = False


class AdminCreateAnnouncementIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=5000)
    severity: Literal["info", "warning", "critical"] = "info"
    site_id: Optional[str] = Field(default=None, max_length=100)
    request_id: Optional[uuid.UUID] = None


class AdminUpdateIncidentIn(BaseModel):
    status: str
    expected_revision: int = Field(ge=0)
    notes: Optional[str] = Field(default=None, max_length=2000)


class DeductionItem(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    amount: float = Field(ge=0, le=1_000_000, multiple_of=0.01)


class PayrollCommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    at: Optional[str] = Field(default=None, max_length=50)
    author: Optional[str] = Field(default=None, max_length=120)


class AdminCreatePayrollIn(BaseModel):
    user_id: str = Field(min_length=1, max_length=100)
    period_start: str = Field(min_length=10, max_length=50)
    period_end: str = Field(min_length=10, max_length=50)
    pay_date: Optional[str] = Field(default=None, min_length=10, max_length=50)
    hours_regular: Optional[float] = Field(default=None, ge=0, le=1000)
    hours_worked: Optional[float] = Field(default=None, ge=0, le=1000)
    hours_overtime: float = Field(default=0.0, ge=0, le=1000)
    pay_rate: Optional[float] = Field(default=None, gt=0, le=1000, multiple_of=0.01)
    hourly_rate: Optional[float] = Field(default=None, gt=0, le=1000, multiple_of=0.01)
    status: Literal["submitted", "under_review"] = "submitted"
    tax_rate: float = Field(default=0, ge=0, le=1)
    overtime_multiplier: float = Field(default=1.5, ge=1, le=10, multiple_of=0.01)
    notes: Optional[str] = Field(default=None, max_length=5000)
    deductions: List[DeductionItem] = Field(default_factory=list, max_length=100)
    paid_via: Optional[Literal["cash", "cheque", "direct_deposit", "interac"]] = None
    comments: List[PayrollCommentIn] = Field(default_factory=list, max_length=500)


class ReviewedPayPeriod(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    revision: int = Field(ge=0, strict=True)


class PayrollOverlapReview(BaseModel):
    periods: List[ReviewedPayPeriod] = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=1, max_length=1000)


class AdminUpdatePayrollIn(BaseModel):
    expected_revision: int = Field(ge=0, strict=True)
    overlap_review: Optional[PayrollOverlapReview] = None
    tax_rate: Optional[float] = Field(default=None, ge=0, le=1)
    overtime_multiplier: Optional[float] = Field(default=None, ge=1, le=10, multiple_of=0.01)
    status: Optional[Literal["submitted", "under_review", "approved", "released", "paid", "cancelled"]] = None
    user_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    period_start: Optional[str] = Field(default=None, min_length=10, max_length=50)
    period_end: Optional[str] = Field(default=None, min_length=10, max_length=50)
    hours_regular: Optional[float] = Field(default=None, ge=0, le=1000)
    hours_worked: Optional[float] = Field(default=None, ge=0, le=1000)
    hours_overtime: Optional[float] = Field(default=None, ge=0, le=1000)
    pay_rate: Optional[float] = Field(default=None, gt=0, le=1000, multiple_of=0.01)
    hourly_rate: Optional[float] = Field(default=None, gt=0, le=1000, multiple_of=0.01)
    pay_date: Optional[str] = Field(default=None, min_length=10, max_length=50)
    notes: Optional[str] = Field(default=None, max_length=5000)
    deductions: Optional[List[DeductionItem]] = Field(default=None, max_length=100)
    paid_via: Optional[Literal["cash", "cheque", "direct_deposit", "interac"]] = None
    comments: Optional[List[PayrollCommentIn]] = Field(default=None, max_length=500)


class AdminUpdateTimeclockIn(BaseModel):
    expected_revision: Optional[int] = Field(default=None, ge=0)
    clock_in: Optional[str] = Field(default=None, max_length=50)
    clock_out: Optional[str] = Field(default=None, max_length=50)
    hours_worked: Optional[float] = Field(default=None, ge=0, le=24)
    notes: Optional[str] = Field(default=None, max_length=2000)


# ============================================================
# ADMIN ROUTES — Dashboard
# ============================================================

@api.get("/admin/dashboard")
async def admin_dashboard(admin=Depends(require_admin), time_zone: str = "UTC"):
    today_start, today_end = local_period(now_utc(), time_zone)
    zone = ZoneInfo(time_zone)
    today = today_start.astimezone(zone)
    first_day = today - timedelta(days=13)
    permissions = normalize_manager_permissions(admin.get("manager_permissions"))
    allowed_site_ids = await assigned_site_ids(admin, include_inactive=True)
    allowed_project_ids = await assigned_project_ids(admin, include_inactive=True)
    assignment_filter = manager_record_filter(allowed_site_ids, allowed_project_ids)
    unassigned_incident_filter = manager_record_filter(allowed_site_ids, allowed_project_ids, allow_unassigned=True)
    assigned_guard_ids = await db.shifts.distinct("user_id", assignment_filter)
    total_guards = await db.users.count_documents({"role": "employee", "id": {"$in": assigned_guard_ids}})
    # Group by local calendar day, including across DST transitions. Only
    # aggregate activity is part of dashboard.view, never individual shifts.
    days = {(first_day + timedelta(days=i)).date().isoformat(): {"sites": 0, "projects": 0}
            for i in range(14)}
    shifts = db.shifts.aggregate([
        {"$match": {**assignment_filter, "status": {"$ne": "cancelled"},
                    "start": {"$gte": iso(first_day.astimezone(timezone.utc)), "$lt": iso(today_end)}}},
        {"$group": {"_id": {
            "day": {"$dateToString": {"format": "%Y-%m-%d", "date": {"$toDate": "$start"}, "timezone": time_zone}},
            "kind": {"$cond": ["$project_id", "projects", "sites"]},
        }, "count": {"$sum": 1}}},
    ])
    async for bucket in shifts:
        key = bucket["_id"]
        days[key["day"]][key["kind"]] = bucket["count"]
    shifts_today = sum(days[today.date().isoformat()].values())
    active_filter = {**assignment_filter, "clock_out": None}
    active_clocked = await db.timeclock.count_documents(active_filter)
    result = {
        "total_guards": total_guards, "shifts_today": shifts_today,
        "active_clocked": active_clocked,
        "shift_activity": [{"date": day, **counts} for day, counts in days.items()],
    }
    if "payroll.manage" in permissions:
        result["pending_payroll"] = await db.payroll.count_documents({
            "user_id": {"$in": assigned_guard_ids}, "status": {"$in": ["submitted", "under_review"]},
        })
    if "incidents.manage" in permissions:
        result["open_incidents"] = await db.incidents.count_documents({
            **unassigned_incident_filter, "status": {"$in": _OPEN_INCIDENTS},
        })
        result["recent_incidents"] = await db.incidents.find(
            unassigned_incident_filter,
            {"_id": 0, "id": 1, "title": 1, "type": 1, "created_at": 1, "status": 1},
        ).sort("created_at", -1).to_list(10)
    if "timeclock.manage" not in permissions:
        return result
    active_entries = await db.timeclock.find(
        active_filter,
        {"_id": 0, "id": 1, "user_id": 1, "clock_in": 1, "site_id": 1, "project_id": 1},
    ).sort("clock_in", -1).to_list(20)
    if active_entries:
        uids = [e["user_id"] for e in active_entries]
        sids = [e["site_id"] for e in active_entries if e.get("site_id") in allowed_site_ids]
        pids = [e["project_id"] for e in active_entries if e.get("project_id")]
        um = {u["id"]: u for u in await db.users.find({"id": {"$in": uids}}, {"_id": 0, "id": 1, "full_name": 1}).to_list(20)}
        names = {"_id": 0, "id": 1, "name": 1}
        sm = {s["id"]: s for s in await db.sites.find({"id": {"$in": sids}}, names).to_list(20)} if sids else {}
        pm = {p["id"]: p for p in await db.projects.find({"id": {"$in": pids}}, names).to_list(20)} if pids else {}
        for e in active_entries:
            e["user"] = um.get(e["user_id"])
            e["site"] = sm.get(e.get("site_id"))
            e["project"] = pm.get(e.get("project_id"))
    result["active_entries"] = active_entries
    return result


# ============================================================
# ADMIN ROUTES — Guards
# ============================================================

DIRECTORY_ORDER = [("full_name", 1), ("id", 1)]
COMPLIANCE_FIELDS = {"_id": 0, "id": 1, "full_name": 1, "email": 1, "employee_number": 1,
                     "licence_number": 1, "licence_expiry": 1, "certifications": 1}
ROSTER_FIELDS = {**COMPLIANCE_FIELDS, "role": 1, "phone": 1, "employment_status": 1,
                "onboarding_complete": 1, "created_at": 1, "access_revision": 1, "access_status": 1}


async def _guard_page(query: str, page: int, size: int):
    criteria = _employee_search(query)
    cursor = db.users.find(criteria, ROSTER_FIELDS).sort(DIRECTORY_ORDER)
    total, guards = await asyncio.gather(
        db.users.count_documents(criteria), cursor.skip((page - 1) * size).limit(size).to_list(size)
    )
    return {"guards": guards, "page": page, "size": size, "total": total, "has_more": page * size < total}


@api.get("/admin/guards")
async def admin_list_guards(admin=Depends(require_admin), page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
                            size: Annotated[int, Query(ge=1, le=500)] = 500):
    return await _guard_page("", page, size)


@api.post("/admin/guards/directory")
async def admin_guard_directory(body: GuardDirectoryRequest, admin=Depends(require_admin)):
    return await _guard_page(body.query, body.page, body.size)


@api.post("/admin/guards", status_code=201)
async def admin_create_guard(body: AdminCreateGuardIn, admin=Depends(require_admin)):
    if await db.users.find_one({"email": body.email.lower()}):
        raise HTTPException(400, "Email already registered")
    user_id = str(uuid.uuid4())
    guard = {
        "id": user_id, "email": body.email.lower(),
        "hashed_password": await asyncio.to_thread(hash_password, body.password),
        "full_name": body.full_name, "phone": body.phone, "role": "employee",
        "access_status": "active",
        "employee_number": body.employee_number or generated_employee_number("employee"),
        "licence_number": body.licence_number, "licence_expiry": body.licence_expiry,
        "certifications": body.certifications, "employment_status": body.employment_status,
        "photo_url": None, "emergency_contact": None, "onboarding_complete": False,
        "created_at": iso(now_utc()),
    }
    await create_account(guard, {"id": admin["id"], "name": admin.get("full_name")}, "manager-portal")
    return safe_user_document(guard)


@api.get("/admin/guards/{guard_id}")
async def admin_get_guard(guard_id: str, admin=Depends(require_admin)):
    guard = await db.users.find_one(
        {"id": guard_id, "role": "employee"}, SENSITIVE_USER_PROJECTION
    )
    if not guard:
        raise HTTPException(404, "Guard not found")
    permissions = normalize_manager_permissions(admin.get("manager_permissions"))
    recent_shifts = recent_clock = None
    if "scheduling.manage" in permissions or "timeclock.manage" in permissions:
        sites = await assigned_site_ids(admin, include_inactive=True)
        projects = await assigned_project_ids(admin, include_inactive=True)
        if "scheduling.manage" in permissions:
            recent_shifts = await db.shifts.find(
                {"user_id": guard_id, **manager_record_filter(sites, projects, scheduling=True)}, {"_id": 0},
            ).sort("start", -1).to_list(10)
            await attach_assignment_names(recent_shifts, sites)
        if "timeclock.manage" in permissions:
            recent_clock = await db.timeclock.find(
                {"user_id": guard_id, **manager_record_filter(sites, projects)},
                {**NO_DUTY_PINGS, "_id": 0, "selfie_in": 0, "selfie_out": 0, "selfie_in_media": 0, "selfie_out_media": 0},
            ).sort("clock_in", -1).to_list(10)
    equipment = await db.equipment.find({"user_id": guard_id}, {"_id": 0}).to_list(20)
    documents = await _wallet_documents(guard_id, _credential_today())
    onboarding = await db.onboarding.find_one({"user_id": guard_id}, {"_id": 0})
    if onboarding or guard.get("emergency_contact"):
        onboarding = {**onboarding_progress(guard, onboarding)["status"],
                      "agreement_receipt": (onboarding or {}).get("agreement_receipt"),
                      "submitted_at": {step: (onboarding or {}).get("submitted_at", {}).get(step)
                                       for step in ONBOARDING_STEPS},
                      "updated_at": (onboarding or {}).get("updated_at")}
    return {
        "guard": guard,
        "recent_shifts": recent_shifts,
        "recent_clock": recent_clock,
        "equipment": equipment,
        "documents": documents,
        "onboarding": onboarding,
    }


@api.put("/admin/guards/{guard_id}")
async def admin_update_guard(guard_id: str, body: AdminUpdateGuardIn, admin=Depends(require_admin)):
    update = body.model_dump(exclude_none=True, exclude={"expected_revision"})
    password = update.pop("password", None)
    if password:
        update["hashed_password"] = await asyncio.to_thread(hash_password, password)
    return await change_account(
        guard_id, "employee", body.expected_revision, update,
        "guard.password_reset" if password else "guard.profile_updated",
        {"id": admin["id"], "name": admin.get("full_name")}, "manager-portal",
    )


# ============================================================
# ADMIN ROUTES — Sites
# ============================================================

SchedulePage = Annotated[int, Query(ge=1, le=1_000_000)]


async def _schedule_options_page(page, sources):
    batches = await asyncio.gather(*(cursor.skip((page - 1) * size).limit(size + 1).to_list(size + 1)
                                     for _, cursor, size in sources))
    result = {key: rows[:size] for (key, _, size), rows in zip(sources, batches)}
    return {**result, "page": page, "has_more": any(len(rows) > size for (_, _, size), rows in zip(sources, batches))}


@api.get("/admin/sites")
async def admin_list_sites(admin=Depends(require_admin), page: SchedulePage = 1):
    scope = manager_assignment_filter(admin["id"])
    order = [("name", 1), ("id", 1)]
    result = await _schedule_options_page(page, [
        ("sites", db.sites.find(scope, {"_id": 0}).sort(order), 500),
        ("projects", db.projects.find(scope, {"_id": 0}).sort(order), 1000),
    ])
    await add_assignment_attachments(result["sites"], "site")
    await add_assignment_attachments(result["projects"], "project")
    return result


@api.get("/admin/site-attachments/{attachment_id}")
async def admin_download_assignment_attachment(attachment_id: str, admin=Depends(require_admin)):
    attachment = await db.site_project_attachments.find_one({"id": attachment_id}, {"_id": 0})
    if not attachment:
        raise HTTPException(404, "Attachment not found")
    if attachment["owner_type"] == "site":
        await require_assigned_site(admin, attachment["owner_id"])
    elif attachment["owner_type"] == "project":
        await require_assigned_project(admin, attachment["owner_id"], include_inactive=True)
    else:
        raise HTTPException(404, "Attachment not found")
    contents, _ = await storage.get(attachment["storage_key"])
    verify_file_bytes(contents, attachment)
    return Response(content=contents, media_type=attachment["content_type"], headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(attachment['file_name'])}",
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })


# ============================================================
# ADMIN ROUTES — Shifts
# ============================================================

@api.get("/admin/scheduling/options")
async def admin_scheduling_options(admin=Depends(require_admin), page: SchedulePage = 1):
    """Supply limited scheduling choices without granting broad record access."""
    guards = db.users.find(
        {"role": "employee", "access_status": {"$in": ["active", None]}},
        {"_id": 0, "id": 1, "full_name": 1, "email": 1, "employee_number": 1},
    ).sort(DIRECTORY_ORDER)
    sites = db.sites.find(
        {**manager_assignment_filter(admin["id"]), "active": {"$ne": False}},
        {"_id": 0, "id": 1, "name": 1, "address": 1, "latitude": 1, "longitude": 1},
    ).sort([("name", 1), ("id", 1)])
    projects = db.projects.find(
        {**manager_assignment_filter(admin["id"]), "active": {"$ne": False}, "status": {"$nin": ["completed", "cancelled"]}},
        {"_id": 0, "id": 1, "site_id": 1, "name": 1, "code": 1, "assignment_type": 1,
         "start_date": 1, "end_date": 1, "address": 1, "city": 1, "status": 1, "latitude": 1, "longitude": 1},
    ).sort([("name", 1), ("id", 1)])
    # Retain the existing first page sizes for older clients.
    sources = [("guards", guards, 500), ("sites", sites, 200), ("projects", projects, 1000)]
    return await _schedule_options_page(page, sources)


class ShiftDirectoryRequest(GuardDirectoryRequest):
    period: Literal["all", "current", "past", "review"] = "all"
    duration: Optional[tuple[float, float]] = None


async def _shift_page(admin, body, *, marketplace):
    """The same authorization and search govern the results, counts and slider."""
    if body.duration and not (0 <= body.duration[0] <= body.duration[1] <= 1e8):
        raise HTTPException(422, "Invalid shift duration range")
    site_ids, project_ids = await asyncio.gather(assigned_site_ids(admin), assigned_project_ids(admin))
    scope = manager_record_filter(site_ids, project_ids, scheduling=True)
    now = now_utc()
    unavailable = {} if marketplace else await coverage_counts(scope, now, unavailable_only=True)
    if body.period == "review":
        if marketplace:
            raise HTTPException(422, "Only assigned shifts have coverage reviews.")
        scope = {"$and": [scope, coverage_period(now), {"user_id": {"$in": list(unavailable)}}]}
    elif body.period != "all":
        scope["end"] = {"$gt" if body.period == "current" else "$lte": iso(now)}
    if term := body.query.strip():
        literal = {"$regex": re.escape(term), "$options": "i"}
        matches = [
            {"site_id": {"$in": await db.sites.distinct("id", {"id": {"$in": site_ids}, "name": literal})}},
            {"project_id": {"$in": await db.projects.distinct("id", {"id": {"$in": project_ids}, "name": literal})}},
        ]
        if not marketplace:
            guards = await db.users.distinct("id", {"role": "employee", "full_name": literal})
            matches.append({"user_id": {"$in": guards}})
        scope = {"$and": [scope, {"$or": matches}]}

    collection = db.open_shifts if marketplace else db.shifts
    direction = 1 if body.period == "review" or (marketplace and body.period != "past") else -1
    duration_filter = []
    if body.duration:
        low, high = body.duration
        duration_filter = [{"$match": {"duration_ms": {"$gte": low * 3600000, "$lte": high * 3600000}}}]

    def date(field):
        return {"$convert": {"input": field, "to": "date", "onError": None, "onNull": None}}

    result = (await collection.aggregate([
        {"$match": scope},
        {"$sort": {"start": direction, "id": direction}},
        {"$project": {"id": 1, "duration_ms": {"$subtract": [date("$end"), date("$start")]}}},
        {"$facet": {
            "bounds": [{"$group": {"_id": None, "max": {"$max": "$duration_ms"}}}],
            "count": [*duration_filter, {"$count": "total"}],
            "rows": [*duration_filter, {"$skip": (body.page - 1) * body.size}, {"$limit": body.size}],
        }},
    ], allowDiskUse=True).to_list(1))[0]
    total = result["count"][0]["total"] if result["count"] else 0
    max_ms = result["bounds"][0]["max"] if result["bounds"] else 0
    ids = [item["id"] for item in result["rows"]]
    shifts = await collection.find({**scope, "id": {"$in": ids}}, {"_id": 0}).sort(
        [("start", direction), ("id", direction)]).to_list(body.size)
    await _describe_shifts(shifts, site_ids, marketplace=marketplace)
    for shift in shifts:
        if shift.get("user_id") in unavailable:
            flag_coverage(shift, now, recorded=shift["has_time_record"])
    return {"shifts": shifts, "total": total, "page": body.page, "size": body.size,
            **({} if marketplace else {"review_total": sum(r["count"] for r in unavailable.values())}),
            "max_hours": max(0, (max_ms or 0) / 3600000)}


async def _describe_shifts(shifts, site_ids, *, marketplace):
    await attach_assignment_names(shifts, site_ids, include_guard=not marketplace)
    if marketplace:
        for shift in shifts:
            shift["claimed_count"] = len(shift.get("claimed_by") or [])
        return
    recorded = set(await db.timeclock.distinct("shift_id", {"shift_id": {"$in": [s["id"] for s in shifts]}}))
    for shift in shifts:
        shift["has_time_record"] = shift["id"] in recorded
        shift.setdefault("instructions_revision", 0)


@api.post("/admin/shifts/directory")
async def admin_shift_directory(body: ShiftDirectoryRequest, admin=Depends(require_admin)):
    return await _shift_page(admin, body, marketplace=False)


@api.post("/admin/open-shifts/directory")
async def admin_open_shift_directory(body: ShiftDirectoryRequest, admin=Depends(require_admin)):
    return await _shift_page(admin, body, marketplace=True)


@api.get("/admin/shifts")
async def admin_list_shifts(
    admin=Depends(require_admin),
    user_id: Optional[str] = None,
    site_id: Optional[str] = None,
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    shift_status: Optional[str] = Query(None, alias="status"),
    page: SchedulePage = 1,
):
    allowed_site_ids = await assigned_site_ids(admin)
    allowed_project_ids = await assigned_project_ids(admin)
    if site_id and site_id not in allowed_site_ids:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This site is not assigned to your manager account")
    access_query = manager_record_filter(allowed_site_ids, allowed_project_ids, scheduling=True)
    q: dict = {"$and": [access_query, {"site_id": site_id}]} if site_id else access_query
    if user_id: q["user_id"] = user_id
    if shift_status: q["status"] = shift_status
    if from_date or to_date:
        q["start"] = {}
        if from_date: q["start"]["$gte"] = from_date
        if to_date: q["start"]["$lte"] = to_date
    cursor = db.shifts.find(q, {"_id": 0}).sort([("start", -1), ("id", -1)])
    result = await _schedule_options_page(page, [("shifts", cursor, 500)])
    await _describe_shifts(result["shifts"], allowed_site_ids, marketplace=False)
    return result


# Directors use the same shifts, guard reservations, reminders and notifications as managers.
SCHEDULE_ZONE = ZoneInfo("America/Toronto")


class CalendarWindow(BaseModel, extra="forbid"):
    actor_role: Literal["director", "board"]
    first: date
    days: Literal[1, 7, 14]


@api.post("/control/schedule/window")
async def control_calendar(body: CalendarWindow, actor=Depends(require_review_actor)):
    if not 1901 <= body.first.year <= 9998:
        raise HTTPException(422, "Select a valid calendar date.")
    midnight = datetime.combine(body.first, datetime.min.time(), SCHEDULE_ZONE)
    start = midnight.astimezone(timezone.utc)
    end = (midnight + timedelta(days=body.days)).astimezone(timezone.utc)
    # Index-friendly coarse bounds include legacy timestamps with explicit offsets.
    # Compare instants below, including shifts starting before the first local midnight.
    query = {"start": {"$lt": (end.date() + timedelta(days=2)).isoformat()},
             "end": {"$gte": (start.date() - timedelta(days=1)).isoformat()}}
    fields = {"_id": 0, "id": 1, "start": 1, "end": 1, "site_id": 1, "project_id": 1,
              "role": 1, "pay_rate": 1, "user_id": 1, "status": 1, "notes": 1,
              "instructions_revision": 1, "spots_available": 1, "urgent": 1, "claimed_by": 1, "waitlist": 1}
    rows = []
    for marketplace, source in [(False, db.shifts), (True, db.open_shifts)]:
        async for row in source.find(query, fields):
            begins, finishes = parse_datetime_utc(row["start"]), parse_datetime_utc(row["end"])
            if begins >= end or finishes <= start:
                continue
            claimed, waiting = len(row.pop("claimed_by", None) or []), len(row.pop("waitlist", None) or [])
            if marketplace and claimed >= row["spots_available"]:
                continue  # Filled spots are already shown as assigned shifts.
            rows.append({**row, "start": iso(begins), "end": iso(finishes),
                         "status": "open" if marketplace else row.get("status", "scheduled"),
                         "remaining": row["spots_available"] - claimed if marketplace else 0,
                         "protected": bool(claimed or waiting)})
            if len(rows) > 5000:
                raise HTTPException(422, "Too many shifts to display. Choose a shorter period.")
    ids = [s["id"] for s in rows if s["status"] != "open"]
    locked = set(await db.timeclock.distinct("shift_id", {"shift_id": {"$in": ids}}))
    for row in rows:
        row["protected"] |= row["id"] in locked or row["status"] not in ("scheduled", "open")
        row.setdefault("instructions_revision", 0)
    guards = await db.users.find(
        {"role": "employee", "$or": [{"access_status": {"$in": ["active", None]}},
                                     {"id": {"$in": list({s["user_id"] for s in rows if s.get("user_id")})}}]},
        {"_id": 0, "id": 1, "full_name": 1, "employee_number": 1, "access_status": 1},
    ).sort(DIRECTORY_ORDER).to_list(10001)
    if len(guards) > 10000:
        raise HTTPException(422, "The guard directory exceeds the schedule limit.")
    enabled = {g["id"] for g in guards if g.get("access_status") in ("active", None)}
    now = now_utc()
    for row in rows:
        if row.get("user_id") not in enabled:
            flag_coverage(row, now, recorded=row["id"] in locked)
    return {"guards": [{"id": g["id"], "name": g["full_name"], "number": str(g.get("employee_number") or ""),
                        "active": g.get("access_status") in ("active", None)} for g in guards],
            "shifts": sorted(rows, key=lambda s: (s["start"], s["id"]))}


class CalendarTarget(BaseModel, extra="forbid"):
    actor_role: Literal["director"]
    id: uuid.UUID


class CalendarAssignment(CalendarTarget):
    action: Literal["assign", "edit"]
    shift: AdminCreateShiftIn
    expected_revision: Optional[int] = Field(default=None, ge=0, le=2**53-1, strict=True)


class CalendarOpening(CalendarTarget):
    action: Literal["post"]
    shift: AdminCreateOpenShiftIn


class CalendarCancel(CalendarTarget):
    action: Literal["cancel"]
    expected_revision: int = Field(ge=0, le=2**53-1, strict=True)


class CalendarWithdraw(CalendarTarget):
    action: Literal["withdraw"]


async def check_calendar_location(shift, session):
    site, project = shift.get("site_id"), shift.get("project_id")
    if not site and not project:
        raise HTTPException(422, "Choose a site or assignment.")
    if site and not await db.sites.find_one({"id": site, "active": {"$ne": False}}, {"_id": 1}, session=session):
        raise HTTPException(409, "Select an active site.")
    if project:
        record = await db.projects.find_one({"id": project, "active": {"$ne": False},
                                             "status": {"$in": ["active", "planned"]}}, session=session)
        if not record or (site and record.get("site_id") != site):
            raise HTTPException(409, "Select an active or planned assignment.")
        if not record.get("start_date") or not record.get("end_date"):
            raise HTTPException(422, "Set the assignment dates before scheduling shifts.")
        first = parse_datetime_utc(shift["start"]).astimezone(SCHEDULE_ZONE).date().isoformat()
        last = (parse_datetime_utc(shift["end"]) - timedelta(microseconds=1)).astimezone(SCHEDULE_ZONE).date().isoformat()
        if first < record["start_date"] or last > record["end_date"]:
            raise HTTPException(422, "Keep the shift within the assignment dates.")


async def record_calendar_change(actor, action, shift, session):
    await db.access_audit.insert_one({
        "id": str(uuid.uuid4()), "source": "disptchr-panel", "action": "schedule." + action,
        "actor": actor, "shift_id": shift["id"], "occurred_at": iso(now_utc()),
        "revision": shift.get("instructions_revision", 0),
        "user_id": shift.get("user_id"), "site_id": shift.get("site_id"), "project_id": shift.get("project_id"),
    }, session=session)


@api.post("/control/schedule/change")
async def control_shift_change(
    body: Annotated[CalendarAssignment | CalendarOpening | CalendarCancel | CalendarWithdraw,
                    Field(discriminator="action")], actor=Depends(require_review_actor),
):
    shift_id = str(body.id)
    if isinstance(body, (CalendarAssignment, CalendarOpening)):
        fields = body.shift.model_dump()
        fields["start"], fields["end"] = validate_shift_interval(body.shift.start, body.shift.end)
        if not fields["role"].strip():
            raise HTTPException(422, "Enter the shift role.")
    if body.action in ("cancel", "edit"):
        if body.expected_revision is None:
            raise HTTPException(422, "Reopen the shift before editing.")
        update = {"status": "cancelled"} if body.action == "cancel" else fields
        await change_scheduled_shift(shift_id, update, body.expected_revision, actor, director=True)
        return {"id": shift_id}

    async def commit(session):
        if body.action == "withdraw":
            removed = await db.open_shifts.find_one_and_delete(
                {"id": shift_id, "claimed_by.0": {"$exists": False}, "waitlist.0": {"$exists": False}},
                session=session)
            if not removed:
                raise HTTPException(409, "This opening changed or has claims. Refresh the schedule.")
            await record_calendar_change(actor, "withdraw", removed, session)
            return
        await check_calendar_location(fields, session)
        if body.action == "post":
            if parse_datetime_utc(fields["end"]) <= now_utc():
                raise HTTPException(422, "Open shifts must end in the future.")
            row = {**fields, "id": shift_id, "posted_by": actor["id"], "posted_at": iso(now_utc()),
                   "claimed_by": [], "waitlist": []}
            await db.open_shifts.insert_one(dict(row), session=session)
        else:
            row = scheduled_shift(fields, shift_id, actor["id"])
            await insert_scheduled_shift(row, session)
        await record_calendar_change(actor, body.action, row, session)

    try:
        await schedules.run(commit)
    except DuplicateKeyError as exc:
        raise HTTPException(409, "This shift was already submitted. Refresh to see it.") from exc
    return {"id": shift_id}


def scheduled_shift(fields, shift_id, creator):
    return {**fields, "id": shift_id, "status": "scheduled", "instructions_acknowledged": False,
            "instructions_revision": 0, "created_by": creator, "created_at": iso(now_utc())}


async def insert_scheduled_shift(shift, session):
    await schedules.require_available(shift, session)
    await db.shifts.insert_one(dict(shift), session=session)
    await schedule_reminder(db, shift, session)
    await notif.shift_notice(db, shift, "assigned", session)


@api.post("/admin/shifts", status_code=201)
async def admin_create_shift(body: AdminCreateShiftIn, admin=Depends(require_admin)):
    start, end = validate_shift_interval(body.start, body.end)
    await require_manager_assignment_access(admin, body.site_id, body.project_id)
    shift = scheduled_shift({**body.model_dump(), "start": start, "end": end}, str(uuid.uuid4()), admin["id"])
    await schedules.run(lambda session: insert_scheduled_shift(shift, session))
    return shift


def check_shift_revision(shift, expected):
    if shift.get("instructions_revision", 0) != expected:
        raise HTTPException(409, "This shift changed. Reopen it to review the latest details.")


@api.put("/admin/shifts/{shift_id}")
async def admin_update_shift(shift_id: str, body: AdminUpdateShiftIn, admin=Depends(require_admin)):
    submitted = body.model_dump(exclude_unset=True, exclude={"expected_revision"})
    update = {
        k: v for k, v in submitted.items()
        if v is not None or k in {"site_id", "project_id"}
    }
    if not update:
        raise HTTPException(400, "No fields to update")
    return await change_scheduled_shift(shift_id, update, body.expected_revision, admin, director=False)


async def change_scheduled_shift(shift_id, update, expected_revision, actor, *, director):
    async def change(session):
        current = await db.shifts.find_one({"id": shift_id}, {"_id": 0}, session=session)
        if not current:
            raise HTTPException(404, "Shift not found")
        if not director:
            await require_manager_assignment_access(actor, current.get("site_id"), current.get("project_id"), existing=True)
        elif current.get("status") != "scheduled":
            raise HTTPException(409, "Only scheduled shifts can be changed.")
        check_shift_revision(current, expected_revision)
        await schedules.check_clock(shift_id, session)
        merged = {**current, **update}
        if current.get("status") == "cancelled" and merged.get("status") != "cancelled":
            raise HTTPException(409, "A cancelled shift cannot be reactivated. Create a new shift.")
        if merged.get("status") != "cancelled" or any(
            current.get(k) != merged.get(k) for k in ("user_id", "site_id", "project_id")
        ):
            if director:
                await check_calendar_location(merged, session)
            else:
                await require_manager_assignment_access(actor, merged.get("site_id"), merged.get("project_id"))
        start, end = validate_shift_interval(merged["start"], merged["end"])
        changes = {**update, "start": start, "end": end}
        cancelled = merged.get("status") == "cancelled"
        reassigned = current["user_id"] != merged["user_id"]
        if cancelled and reassigned:
            raise HTTPException(409, "A cancelled shift cannot be reassigned")
        # The portal sends wall-clock times back with a possibly different UTC offset.
        # An unchanged form must not invalidate a guard's confirmation or send another alert.
        changed = (any(merged.get(field) != current.get(field)
                       for field in ("user_id", "site_id", "project_id", "role", "pay_rate", "status", "hours_worked"))
                   or (merged.get("notes") or "") != (current.get("notes") or "")
                   or (start, end) != validate_shift_interval(current["start"], current["end"]))
        if not changed:
            return current
        if not cancelled:
            await schedules.require_available(merged, session)
        if reassigned:
            await schedules.transfer_claim(current, merged["user_id"], session)
        await schedules.cancel_swaps(shift_id, session)
        changes["instructions_acknowledged"] = False
        mutation = {"$set": changes, "$inc": {"instructions_revision": 1},
                    "$unset": {"instructions_acknowledged_at": ""}}
        if cancelled:
            mutation["$unset"]["claimed_from_open"] = ""
        result = await db.shifts.find_one_and_update(
            {"id": shift_id}, mutation, projection={"_id": 0}, session=session,
            return_document=ReturnDocument.AFTER,
        )
        await schedule_reminder(db, result, session)
        if cancelled:
            if current.get("status") != "cancelled":
                await schedules.release(current.get("claimed_from_open"), current["user_id"], session)
                await notif.shift_notice(db, current, "cancelled", session)
        elif reassigned:
            await notif.shift_notice(db, current, "reassigned", session)
            await notif.shift_notice(db, result, "assigned", session)
        else:
            await notif.shift_notice(db, result, "updated", session)
        if director:
            await record_calendar_change(actor, "cancel" if cancelled else "edit", result, session)
        return result

    return await schedules.run(change)


@api.delete("/admin/shifts/{shift_id}", status_code=204)
async def admin_delete_shift(shift_id: str, expected_revision: int = Query(ge=0, le=2**63 - 1),
                             admin=Depends(require_admin)):
    async def remove(session):
        shift = await db.shifts.find_one({"id": shift_id}, session=session)
        if not shift:
            raise HTTPException(404, "Shift not found")
        await require_manager_assignment_access(admin, shift.get("site_id"), shift.get("project_id"), existing=True)
        check_shift_revision(shift, expected_revision)
        await schedules.check_clock(shift_id, session)
        await db.shifts.delete_one({"id": shift_id}, session=session)
        await schedules.cancel_swaps(shift_id, session)
        await schedules.release(shift.get("claimed_from_open"), shift["user_id"], session)
        if shift.get("status") != "cancelled":
            await notif.shift_notice(db, shift, "removed", session)

    await schedules.run(remove)


# ============================================================
# ADMIN ROUTES — Open Shifts
# ============================================================

@api.get("/admin/open-shifts")
async def admin_list_open_shifts(admin=Depends(require_admin), page: SchedulePage = 1):
    allowed_site_ids = await assigned_site_ids(admin)
    allowed_project_ids = await assigned_project_ids(admin)
    access = manager_record_filter(allowed_site_ids, allowed_project_ids, scheduling=True)
    cursor = db.open_shifts.find(access, {"_id": 0}).sort([("start", 1), ("id", 1)])
    result = await _schedule_options_page(page, [("shifts", cursor, 200)])
    await _describe_shifts(result["shifts"], allowed_site_ids, marketplace=True)
    return result


@api.post("/admin/open-shifts", status_code=201)
async def admin_create_open_shift(body: AdminCreateOpenShiftIn, admin=Depends(require_admin)):
    body.start, body.end = validate_shift_interval(body.start, body.end)
    await require_manager_assignment_access(admin, body.site_id, body.project_id)
    if parse_datetime_utc(body.end) <= scheduling.claim_time():
        raise HTTPException(422, "Open shifts must end in the future.")
    await check_calendar_location(body.model_dump(), None)
    shift = {"id": str(uuid.uuid4()), **body.model_dump(), "posted_at": iso(now_utc()), "claimed_by": [], "waitlist": [], "posted_by": admin["id"]}
    await db.open_shifts.insert_one(shift); shift.pop("_id", None)
    return shift


@api.delete("/admin/open-shifts/{shift_id}", status_code=204)
async def admin_delete_open_shift(shift_id: str, admin=Depends(require_admin)):
    shift = await db.open_shifts.find_one({"id": shift_id})
    if not shift:
        raise HTTPException(404, "Open shift not found")
    await require_manager_assignment_access(admin, shift.get("site_id"), shift.get("project_id"), existing=True)
    r = await db.open_shifts.delete_one({"id": shift_id, "claimed_by.0": {"$exists": False},
                                         "waitlist.0": {"$exists": False}})
    if r.deleted_count == 0:
        raise HTTPException(409, "Resolve existing claims and waitlist entries before removing this shift.")


# ============================================================
# ADMIN ROUTES — Announcements
# ============================================================

@api.get("/admin/announcements")
async def admin_list_announcements(admin=Depends(require_admin),
                                   limit: Annotated[int, Query(ge=1, le=200)] = 200,
                                   before: InboxCursor = None):
    site_ids = await assigned_site_ids(admin)
    items, cursor = await inbox.page(
        db.announcements, {"withdrawn_at": None, "site_id": {"$in": [None, *site_ids]}},
        "posted_at", limit, before, {"_id": 0, "posted_by_id": 0},
    )
    for item in items:
        item["read_count"] = len(item.pop("read_by", None) or [])
        recipients = item.pop("recipient_ids", None)
        # Legacy posts did not record their original audience.
        item["total_guards"] = len(recipients) if recipients is not None else None
    return {"announcements": items, "next_cursor": cursor}


@api.get("/admin/announcements/sites")
async def admin_announcement_sites(admin=Depends(require_admin), page: SchedulePage = 1):
    site_ids = await assigned_site_ids(admin)
    sites = db.sites.find(
        {"id": {"$in": site_ids}, "active": {"$ne": False}},
        {"_id": 0, "id": 1, "name": 1},
    ).sort([("name", 1), ("id", 1)])
    return await _schedule_options_page(page, [("sites", sites, 200)])


@api.post("/admin/announcements", status_code=201)
async def admin_create_announcement(body: AdminCreateAnnouncementIn, admin=Depends(require_admin)):
    content = {"title": body.title.strip(), "body": body.body.strip(),
               "site_id": body.site_id, "severity": body.severity}
    if not content["title"] or not content["body"] or any(c in content["title"] for c in "\r\n"):
        raise HTTPException(422, "Enter a single-line title and a message.")
    if body.site_id is not None:
        site = await require_assigned_site(admin, body.site_id)
        if site.get("active") is False:
            raise HTTPException(409, "Choose an active site.")
        projects = await assigned_project_ids(admin)
    ann_id = (str(uuid.uuid5(uuid.NAMESPACE_URL, f"disptchr:announcement:{admin['id']}:{body.request_id}"))
              if body.request_id else str(uuid.uuid4()))

    def result(ann):
        if ann.get("withdrawn_at") or any(ann.get(k) != v for k, v in content.items()):
            raise HTTPException(409, "This request was already used. Start a new announcement.")
        return {**content, "id": ann_id, "posted_at": ann["posted_at"], "posted_by": ann["posted_by"],
                "read_count": len(ann["read_by"]), "total_guards": len(ann["recipient_ids"])}

    async def publish(session):
        existing = await db.announcements.find_one({"id": ann_id}, session=session)
        if existing:
            return result(existing)
        now = now_utc()
        guard_filter = {"role": "employee", "$or": [
            {"access_status": "active"}, {"access_status": {"$exists": False}},
        ]}
        if body.site_id is not None:
            shifts = db.shifts.find({
                "site_id": body.site_id, "project_id": {"$in": [None, *projects]},
                "status": {"$in": ["scheduled", "active"]},
            }, {"user_id": 1, "status": 1, "end": 1}, session=session)
            eligible = {row["user_id"] async for row in shifts if row.get("user_id") and (
                row["status"] == "active" or (row.get("end") and parse_datetime_utc(row["end"]) > now))}
            guard_filter["id"] = {"$in": list(eligible)}
        guards = await db.users.find(guard_filter, {"id": 1, "email": 1}, session=session).to_list(None)
        if not guards:
            raise HTTPException(409, "No eligible guards for this audience. Check the shift assignments.")
        ids = [g["id"] for g in guards]
        ann = {**content, "id": ann_id, "posted_by_id": admin["id"],
               "posted_by": admin.get("full_name") or "Manager", "posted_at": iso(now),
               "read_by": [], "recipient_ids": ids}
        await db.announcements.insert_one(ann, session=session)
        await notif.save_inapp(db, ids, ann["title"], "Open the announcement to read the full message.",
                               category="announcement", announcement_id=ann_id, session=session, required=True)
        if not notif.STAGING:
            jobs = [job_document("push", {"recipients": ids}, f"announcement:{ann_id}:push")]
            jobs.extend(job_document("email", {"to": g["email"]}, f"announcement:{ann_id}:email:{g['id']}")
                        for g in guards if g.get("email"))
            await db.notification_jobs.insert_many(jobs, session=session)
        return result(ann)

    try:
        return await schedules.run(publish)
    except DuplicateKeyError:
        existing = await db.announcements.find_one({"id": ann_id})
        if not existing:
            raise
        return result(existing)


@api.delete("/admin/announcements/{ann_id}", status_code=204)
async def admin_delete_announcement(ann_id: str, admin=Depends(require_admin)):
    query = {"id": ann_id, "withdrawn_at": None}
    announcement = await db.announcements.find_one(query, {"site_id": 1})
    if not announcement:
        raise HTTPException(404, "Announcement not found")
    if announcement.get("site_id"):
        await require_assigned_site(admin, announcement["site_id"])

    async def withdraw(session):
        # Keep the request identity so delayed retries cannot republish deleted content.
        removed = await db.announcements.replace_one(query, {
            "id": ann_id, "withdrawn_at": iso(now_utc()), "withdrawn_by": admin["id"],
        }, session=session)
        if not removed.matched_count:
            raise HTTPException(404, "Announcement not found")
        await db.notifications.update_many({"announcement_id": ann_id}, {
            "$set": {"category": "general", "title": "Announcement withdrawn",
                     "body": "This message is no longer available.", "read": True},
            "$unset": {"announcement_id": "", "link": ""},
        }, session=session)

    await schedules.run(withdraw)


# ============================================================
# ADMIN ROUTES — Incidents
# ============================================================

@api.get("/admin/incidents")
async def admin_list_incidents(
    admin=Depends(require_admin),
    inc_status: Annotated[Optional[str], Query(alias="status", max_length=30)] = None,
    severity: Optional[Literal["low", "medium", "high", "critical"]] = None,
    mine: bool = False,
    search: Annotated[Optional[str], Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 200,
    before: InboxCursor = None,
):
    assigned_sites = await assigned_site_ids(admin, include_inactive=True)
    assigned_projects = await assigned_project_ids(admin, include_inactive=True)
    audience = manager_record_filter(assigned_sites, assigned_projects, allow_unassigned=True)
    filters = {}
    if inc_status == "unresolved":
        filters["status"] = {"$in": _OPEN_INCIDENTS}
    elif inc_status:
        if inc_status not in _INCIDENT_STATUSES:
            raise HTTPException(422, "Unknown incident status")
        filters["status"] = inc_status
    if severity:
        filters["severity"] = severity
    if mine:
        filters["assigned_to"] = admin["id"]
    if search and search.strip():
        term = {"$regex": re.escape(search.strip()), "$options": "i"}
        sites = await db.sites.distinct("id", {"id": {"$in": assigned_sites}, "name": term})
        projects = await db.projects.distinct("id", {"id": {"$in": assigned_projects}, "name": term})
        filters["$or"] = [{"id": search.strip()}, {"user_name": term}, {"type": term},
                          {"site_id": {"$in": sites}}, {"project_id": {"$in": projects}}]
    # Full witness, attestation and review details load only when a manager opens the report.
    summary = {"_id": 0, **dict.fromkeys((
        "id", "user_id", "user_name", "type", "severity", "site_id", "project_id", "status",
        "created_at", "revision", "assigned_to", "assigned_name", "photo_media.id",
    ), 1)}
    items, cursor = await inbox.page(db.incidents, audience, "created_at", limit, before, summary, filters)
    for inc in items:
        inc["photo_ids"] = [m["id"] for m in inc.pop("photo_media", None) or [] if m.get("id")]
    await attach_assignment_names(items, assigned_sites)
    return {"incidents": items, "next_cursor": cursor}


@api.put("/admin/incidents/{inc_id}")
async def admin_update_incident(inc_id: str, body: AdminUpdateIncidentIn, admin=Depends(require_admin)):
    return await apply_incident_review(
        inc_id, IncidentStatusIn(status=body.status, expected_revision=body.expected_revision), admin, review_notes=body.notes,
    )


# ============================================================
# ADMIN ROUTES — Payroll
# ============================================================

PAYROLL_FEATURE_KEYS = {"paystub", "bulk", "dashboard", "anomaly", "overlap", "comments"}
PAYROLL_COLUMN_KEYS = {"guard", "period", "hours", "rate", "gross", "deductions", "net", "paid_via", "status", "lic", "projects"}
TIMESHEET_COLUMN_KEYS = {"guard_name", "lic", "status", "shifts", "hours", "period", "projects", "rate", "gross"}


@api.get("/admin/preferences/payroll")
async def get_manager_payroll_preferences(admin=Depends(require_admin)):
    return admin.get("manager_preferences", {}).get("payroll", {})


@api.patch("/admin/preferences/payroll")
async def update_manager_payroll_preferences(body: ManagerPayrollPreferencesIn, admin=Depends(require_admin)):
    updates: dict = {}
    if body.features is not None:
        updates["manager_preferences.payroll.features"] = {
            key: bool(value) for key, value in body.features.items() if key in PAYROLL_FEATURE_KEYS
        }
    if body.columns is not None:
        updates["manager_preferences.payroll.columns"] = {
            key: bool(value) for key, value in body.columns.items() if key in PAYROLL_COLUMN_KEYS
        }
    if body.timesheet_columns is not None:
        updates["manager_preferences.payroll.timesheet_columns"] = {
            key: bool(value) for key, value in body.timesheet_columns.items() if key in TIMESHEET_COLUMN_KEYS
        }
    if updates:
        await db.users.update_one({"id": admin["id"]}, {"$set": updates})
    fresh = await db.users.find_one({"id": admin["id"]}, {"_id": 0, "manager_preferences": 1})
    return (fresh or {}).get("manager_preferences", {}).get("payroll", {})

@api.get("/admin/payroll")
async def admin_list_payroll(
    admin=Depends(require_admin),
    user_id: Optional[str] = None,
    payroll_status: Optional[str] = Query(None, alias="status"),
):
    q: dict = {}
    if user_id: q["user_id"] = user_id
    if payroll_status: q["status"] = payroll_status
    periods = await db.payroll.find(q, {"_id": 0, "import_shift_keys": 0, "clock_entry_ids": 0}).sort("period_end", -1).to_list(None)
    if periods:
        uids = list({p["user_id"] for p in periods})
        fields = {"_id": 0, "id": 1, "full_name": 1, "employee_number": 1, "licence_number": 1}
        um = {u["id"]: u for u in await db.users.find({"id": {"$in": uids}}, fields).to_list(None)}
        for p in periods:
            p["user"] = um.get(p["user_id"])
            p.setdefault("revision", 0)
    return {"periods": periods}


@api.get("/admin/payroll/guards")
async def admin_payroll_guards(admin=Depends(require_admin)):
    guards = await db.users.find(
        {"role": "employee"},
        {"_id": 0, "id": 1, "full_name": 1, "email": 1, "employee_number": 1,
         "licence_number": 1, "licence_expiry": 1, "hourly_rate": 1},
    ).sort("full_name", 1).to_list(None)
    return {"guards": guards}


@api.post("/admin/payroll", status_code=201)
async def admin_create_payroll(body: AdminCreatePayrollIn, admin=Depends(require_admin)):
    if not await db.users.find_one({"id": body.user_id, "role": "employee"}, {"_id": 1}):
        raise HTTPException(404, "Guard not found")
    validate_payroll_period(body.period_start, body.period_end, body.pay_date)
    hours_reg = body.hours_regular if body.hours_regular is not None else (body.hours_worked or 0.0)
    rate = body.pay_rate if body.pay_rate is not None else body.hourly_rate
    if rate is None:
        raise HTTPException(422, "Pay rate is required")
    period_key = payroll_period_key(body.user_id, body.period_start, body.period_end)
    existing = await db.payroll.find_one({
        "status": {"$ne": "cancelled"},
        "user_id": body.user_id,
        "period_start": {"$regex": f"^{re.escape(body.period_start[:10])}"},
        "period_end": {"$regex": f"^{re.escape(body.period_end[:10])}"},
    }, {"_id": 1})
    if existing:
        raise HTTPException(409, "A payroll record already exists for this guard and period")
    deductions = [d.model_dump() for d in body.deductions]
    record = {
        "id": str(uuid.uuid4()), "user_id": body.user_id, "period_key": period_key, "revision": 0,
        "period_start": body.period_start, "period_end": body.period_end,
        "pay_date": body.pay_date or body.period_end,
        "hours_regular": hours_reg, "hours_overtime": body.hours_overtime,
        "deductions": deductions,
        **pay_amounts(hours_reg, body.hours_overtime, rate, body.overtime_multiplier, body.tax_rate, deductions),
        "status": body.status, "notes": body.notes or "",
        "paid_via": body.paid_via,
        "comments": [
            {
                "text": comment.text.strip(), "at": iso(now_utc()),
                "author": admin.get("full_name") or "Manager", "author_id": admin["id"],
            }
            for comment in body.comments
        ],
        "pay_stub_url": None,
        "created_by": admin["id"], "created_at": iso(now_utc()),
    }
    try:
        await db.payroll.insert_one(record)
    except DuplicateKeyError:
        raise HTTPException(409, "A payroll record already exists for this guard and period")
    record.pop("_id", None)
    return record


# ── Timesheet Import ────────────────────────────────────────────────────────

async def payroll_matches(licences, session=None):
    matches = {}
    async for user in db.users.find(
        {"licence_number": {"$in": list(licences)}, "role": "employee"},
        {"_id": 0, "id": 1, "full_name": 1, "licence_number": 1}, session=session,
    ):
        key = user["licence_number"]
        # An ambiguous licence must never select an arbitrary employee.
        matches[key] = None if key in matches else user
    return matches


_import_slots = asyncio.Semaphore(2)


@api.post("/admin/payroll/parse-timesheet")
async def parse_timesheet_upload(
    file: UploadFile = File(...),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    admin=Depends(require_admin),
):
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "Choose an end date on or after the start date.")
    name = Path(file.filename or "").name
    async with _import_slots:
        data = await file.read(MAX_UPLOAD_BYTES + 1)
        if not data:
            raise HTTPException(400, "The timesheet is empty")
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "The timesheet must be 10 MB or smaller")
        await scan_upload_or_reject(name, data)
        preview = await asyncio.to_thread(parse_workbook, data, Path(name).suffix.lower(), from_date, to_date)
    parsed = preview.pop("guards")
    if len(parsed) > 5000:
        raise HTTPException(413, "Split the workbook into batches of up to 5,000 guards.")
    matches = await payroll_matches(g["lic_number"] for g in parsed)
    guards = []
    for group in parsed:
        lic = group["lic_number"]
        user = matches.get(lic)
        if lic in matches and not user:
            preview["issues"].extend({"row": row, "reason": "Multiple employee accounts have this licence."}
                                     for row in group["source_rows"])
            continue
        group.update(user_id=user["id"] if user else None, matched_name=user["full_name"] if user else None,
                     matched=bool(user))
        guards.append(group)

    preview["issues"].sort(key=lambda issue: issue["row"])
    if not guards and not preview["issues"]:
        raise HTTPException(422, "No shifts in this date range. Check the dates and worksheet.")
    preview_id = str(uuid.uuid4())
    if guards:
        # Keep the authoritative figures server-side. No uploaded workbook is persisted.
        try:
            await db.payroll_previews.insert_one({
                "_id": preview_id, "actor": admin["id"], "expires_at": now_utc() + timedelta(minutes=30),
                "sha256": hashlib.sha256(data).hexdigest(), "exclusions": len(preview["issues"]), "guards": guards,
            })
        except DocumentTooLarge as exc:
            raise HTTPException(413, "Preview too large. Choose a shorter pay period.") from exc
    return {
        **preview, "preview_id": preview_id,
        "guards": [{k: v for k, v in row.items() if k not in ("shift_keys", "shift_dates")} for row in guards],
        "total_guards": len(guards), "total_shifts": sum(g["shift_count"] for g in guards),
        "total_hours": round(sum(g["total_hours"] for g in guards), 2),
        "matched_guards": sum(g["matched"] for g in guards),
    }


class ImportRate(BaseModel):
    model_config = {"extra": "forbid"}
    lic_number: str = Field(min_length=1, max_length=80)
    pay_rate: float = Field(gt=0, le=1000, multiple_of=0.01)


class PayrollImportIn(BaseModel):
    model_config = {"extra": "forbid"}
    preview_id: str = Field(min_length=36, max_length=36)
    entries: List[ImportRate] = Field(min_length=1, max_length=500)
    acknowledge_exclusions: bool = False


@api.post("/admin/payroll/bulk-create", status_code=201)
async def bulk_create_payroll(body: PayrollImportIn, admin=Depends(require_admin)):
    rates = {item.lic_number: item.pay_rate for item in body.entries}
    if len(rates) != len(body.entries):
        raise HTTPException(422, "Select each guard once.")
    records = []
    conflict = "A selected shift or pay period was already imported. No new drafts were saved."

    async def commit(session):
        records.clear()
        preview = await db.payroll_previews.find_one({
            "_id": body.preview_id, "actor": admin["id"], "expires_at": {"$gt": now_utc()},
        }, session=session)
        if not preview:
            raise HTTPException(409, "Preview expired or unavailable. Preview the file again.")
        if preview["exclusions"] and not body.acknowledge_exclusions:
            raise HTTPException(422, "Review and acknowledge the excluded rows first.")
        selected = [g for g in preview["guards"] if g["lic_number"] in rates]
        if len(selected) != len(rates):
            raise HTTPException(409, "The selection differs from the preview. Preview the file again.")
        matches = await payroll_matches(rates, session)
        legacy = []
        for g in selected:
            lic = g["lic_number"]
            match = matches.get(lic)
            if (lic in matches and not match) or (match and match["id"]) != g["user_id"]:
                raise HTTPException(409, "An employee licence changed. Preview the file again.")
            uid = g["user_id"] or f"ext:{lic}"
            start, end = g["period_start"], g["period_end"]
            legacy.append({"user_id": uid, "period_start": {"$regex": f"^{start}"},
                           "period_end": {"$regex": f"^{end}"}})
            records.append({
                "id": str(uuid.uuid4()), "user_id": uid, "period_key": payroll_period_key(uid, start, end),
                "lic_number": lic, "guard_name_import": g["guard_name"],
                "period_start": start, "period_end": end, "pay_date": end,
                "hours_regular": g["total_hours"], "hours_overtime": 0.0,
                **pay_amounts(g["total_hours"], 0, rates[lic], 1.5, 0, []),
                "revision": 0, "deductions": [], "status": "submitted", "paid_via": None,
                "notes": f"Imported from timesheet · {g['shift_count']} shifts · " + ", ".join(g["projects"]),
                "pay_stub_url": None, "imported": True, "shift_count": g["shift_count"],
                "shift_dates": g["shift_dates"], "source_rows": g["source_rows"],
                "import_sha256": preview["sha256"], "import_shift_keys": g["shift_keys"],
                "created_by": admin["id"], "created_at": iso(now_utc()),
            })
        if await db.payroll.find_one({"status": {"$ne": "cancelled"}, "$or": legacy}, {"_id": 1}, session=session):
            raise HTTPException(409, conflict)
        await db.payroll.insert_many([dict(row) for row in records], session=session)

    try:
        await schedules.run(commit)
    except (DuplicateKeyError, BulkWriteError) as exc:
        # Standalone development MongoDB cannot roll back an ordered partial insert.
        if isinstance(exc, BulkWriteError):
            errors = exc.details.get("writeErrors", [])
            if not errors or any(item["code"] != 11000 for item in errors):
                raise
        await db.payroll.delete_many({"id": {"$in": [row["id"] for row in records]}})
        raise HTTPException(409, conflict) from exc
    return {"created": len(records)}


@api.put("/admin/payroll/{payroll_id}")
async def admin_update_payroll(payroll_id: str, body: AdminUpdatePayrollIn, admin=Depends(require_admin)):
    current = await db.payroll.find_one({"id": payroll_id})
    if not current:
        raise HTTPException(404, "Payroll record not found")
    if body.expected_revision != current.get("revision", 0):
        raise HTTPException(409, "Payroll changed. Refresh before editing.")
    raw = body.model_dump(exclude_unset=True, exclude={"expected_revision", "overlap_review"})
    if raw.get("hours_worked") is not None and raw.get("hours_regular") is None:
        raw["hours_regular"] = raw["hours_worked"]
    if raw.get("hourly_rate") is not None and raw.get("pay_rate") is None:
        raw["pay_rate"] = raw["hourly_rate"]
    raw.pop("hours_worked", None); raw.pop("hourly_rate", None)
    if raw.get("deductions") is not None:
        raw["deductions"] = [d if isinstance(d, dict) else d.model_dump() for d in raw["deductions"]]
    if raw.get("comments") is not None:
        incoming = [comment if isinstance(comment, dict) else comment.model_dump() for comment in raw["comments"]]
        existing_comments = current.get("comments") or []
        if len(incoming) < len(existing_comments):
            raise HTTPException(409, "Payroll approval comments are append-only")
        for index, existing in enumerate(existing_comments):
            candidate = incoming[index]
            if any(candidate.get(key) != existing.get(key) for key in ("text", "at", "author")):
                raise HTTPException(409, "Payroll approval comments are append-only")
        raw["comments"] = existing_comments + [
            {
                "text": comment["text"].strip(),
                "at": iso(now_utc()),
                "author": admin.get("full_name") or "Manager",
                "author_id": admin["id"],
            }
            for comment in incoming[len(existing_comments):]
        ]
    update = {k: v for k, v in raw.items() if v is not None or k == "paid_via"}
    if not update:
        raise HTTPException(400, "No fields to update")
    check_transition(current, update)
    merged = {**current, **update}
    if current.get("imported") and (
        merged["user_id"] != current["user_id"] or
        (merged["status"] != current["status"] and merged["status"] in {"approved", "released"})
    ):
        licence = current.get("lic_number")
        match = (await payroll_matches([licence])).get(licence)
        if not match or match["id"] != merged["user_id"]:
            raise HTTPException(409, "Link this import to one employee with the same licence before approval.")
    validate_payroll_period(merged["period_start"], merged["period_end"], merged.get("pay_date"))
    if not str(merged["user_id"]).startswith("ext:") and not await db.users.find_one(
        {"id": merged["user_id"], "role": "employee"}, {"_id": 1}
    ):
        raise HTTPException(404, "Guard not found")
    new_period_key = payroll_period_key(merged["user_id"], merged["period_start"], merged["period_end"])
    duplicate = await db.payroll.find_one({
        "status": {"$ne": "cancelled"},
        "id": {"$ne": payroll_id},
        "$or": [
            {"period_key": new_period_key},
            {
                "user_id": merged["user_id"],
                "period_start": {"$regex": f"^{re.escape(merged['period_start'][:10])}"},
                "period_end": {"$regex": f"^{re.escape(merged['period_end'][:10])}"},
            },
        ],
    }, {"_id": 1})
    if duplicate:
        raise HTTPException(409, "A payroll record already exists for this guard and period")
    source = current["status"]
    target = merged["status"]
    # New approvals are checked against all prior commitments. Older approvals
    # have no check on file and must go through this review before release.
    review_required = target != source and (
        target == "approved" or (target == "released" and not current.get("overlap_checked"))
    )
    if body.overlap_review and not review_required:
        raise HTTPException(409, "Only a pending approval or unchecked release can record an overlap review.")
    if merged.get("imported") and target not in ("cancelled", "paid") and (
        target in ("approved", "released") or any(k in update for k in ("period_start", "period_end"))
    ) and any(
        not merged["period_start"][:10] <= day[:10] <= merged["period_end"][:10]
        for day in merged.get("shift_dates") or []
    ):
        raise HTTPException(409, "The pay period must include every imported shift date.")
    revision = body.expected_revision + 1
    if merged.get("line_items") and target != "cancelled" and any(
        key in update and merged[key] != current.get(key) for key in ("hours_regular", "hours_overtime")
    ):
        check_clock_hours(merged)
    if source not in ("approved", "released"):
        amounts = pay_amounts(
            merged.get("hours_regular", merged.get("hours_worked", 0)), merged.get("hours_overtime", 0),
            merged.get("pay_rate", merged.get("hourly_rate")), merged.get("overtime_multiplier", 1.5),
            merged.get("tax_rate", 0), merged.get("deductions") or [],
        )
        update.update(amounts)
    if merged.get("line_items") and (
        merged["user_id"] != current["user_id"] or any(
            merged[key][:10] != current[key][:10] for key in ("period_start", "period_end")
        )
    ):
        raise HTTPException(409, "Recalculate timeclock entries for a different guard or period")
    update.update({"period_key": new_period_key, "revision": revision,
                   "updated_by": admin["id"], "updated_at": iso(now_utc())})
    if target == "cancelled":
        # Preserve the cancelled record but allow a replacement for this period.
        update["period_key"] = f"cancelled:{payroll_id}"
    if target != source:
        update["history"] = [*(current.get("history") or []), {
            "from": source, "to": target, "at": update["updated_at"], "by": admin["id"],
        }]
    notify = target != source and target in FINAL
    generated = None
    if notify:
        guard = await db.users.find_one(
            {"id": merged["user_id"], "role": "employee"},
            {"_id": 0, "full_name": 1, "employee_number": 1, "email": 1},
        )
        if not guard:
            raise HTTPException(404, "Guard not found")
        if target == "released" or not current.get("pay_stub_url"):
            update["user_name"] = guard["full_name"]
            update["employee_number"] = guard.get("employee_number")
            update["company_name"] = COMPANY["name"]
            generated = await _generate_pay_stub_pdf({**merged, **update})
            update["pay_stub_url"] = generated

    async def commit(session):
        mutation = {"$set": update}
        if target == "cancelled":
            mutation["$unset"] = {"import_shift_keys": "", "clock_entry_ids": ""}
        elif merged.get("line_items") and target in ("approved", "released") and target != source:
            latest = await clock_source(db, merged, session)
            check_clock_source(merged, latest)
            mutation["$set"] = {**update, "clock_entry_ids": latest["clock_entry_ids"]}
        if review_required:
            if not merged.get("line_items"):
                # Calculated runs already share this employee write in clock_source.
                await serialize_clock(db, merged["user_id"], session)
            evidence = await review_overlaps(db, merged, body.overlap_review, session)
            changes = {**mutation["$set"], "overlap_checked": True}
            if evidence:
                events = update["history"]
                changes["history"] = [*events[:-1], {**events[-1], "overlap_review": evidence}]
            mutation["$set"] = changes
        updated = await db.payroll.find_one_and_update(
            revision_filter(current), mutation, projection={"_id": 0, "import_shift_keys": 0, "clock_entry_ids": 0},
            return_document=ReturnDocument.AFTER, session=session,
        )
        if not updated:
            raise HTTPException(409, "Payroll changed. Refresh before editing.")
        if notify:
            uid = updated["user_id"]
            key = f"payroll:{payroll_id}:{target}"
            title = f"Payroll {target}"
            message = f"Pay for the period ending {updated['period_end'][:10]} is {target}."
            await enqueue_job(db, "push", {"recipients": [uid]}, key + ":push", session=session)
            if guard.get("email"):
                html = notif.email_template(title, [message], cta_text="View Pay Stub", cta_link=f"disptchr://payroll?periodId={payroll_id}")
                await enqueue_job(db, "email", {
                    "to": guard["email"], "subject": title, "html": html, "text": message,
                }, key + ":email", session=session)
            await notif.save_inapp(db, [uid], title, message, category="payroll", link=f"/payroll/{payroll_id}",
                                   session=session, required=True)
        return updated

    try:
        updated = await schedules.run(commit)
    except Exception as exc:
        if generated and not await db.payroll.find_one({"pay_stub_url": generated}, {"_id": 1}):
            await _delete_stored_file(generated)
        if isinstance(exc, DuplicateKeyError):
            raise HTTPException(409, "Payroll already exists or changed. Refresh and try again.") from exc
        raise
    previous = current.get("pay_stub_url")
    if generated and previous and previous != generated:
        await _delete_stored_file(previous)
    return updated


@api.delete("/admin/payroll/{payroll_id}", status_code=204)
async def admin_delete_payroll(payroll_id: str, expected_revision: int = Query(ge=0), admin=Depends(require_admin)):
    current = await db.payroll.find_one({"id": payroll_id})
    if not current:
        raise HTTPException(404, "Payroll record not found")
    if current.get("status") != "submitted":
        raise HTTPException(409, "Only submitted payroll entries can be deleted")
    if expected_revision != current.get("revision", 0):
        raise HTTPException(409, "Payroll changed. Refresh before deleting.")
    record = await db.payroll.find_one_and_delete(revision_filter(current))
    if not record:
        raise HTTPException(409, "Payroll changed. Refresh before deleting.")
    if record.get("pay_stub_url"):
        await _delete_stored_file(record["pay_stub_url"])


# ============================================================
# ADMIN ROUTES — Timeclock
# ============================================================

@api.get("/admin/timeclock")
async def admin_list_timeclock(
    admin=Depends(require_admin),
    user_id: Optional[str] = None,
    active_only: bool = False,
    state: Literal["all", "active", "pending", "approved"] = "all",
    search: Annotated[Optional[str], Query(max_length=120)] = None,
    before: InboxCursor = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 200,
):
    allowed_site_ids = await assigned_site_ids(admin, include_inactive=True)
    allowed_project_ids = await assigned_project_ids(admin, include_inactive=True)
    audience = manager_record_filter(allowed_site_ids, allowed_project_ids)
    filters = []
    if user_id:
        filters.append({"user_id": user_id})
    if active_only or state == "active":
        filters.append({"clock_out": None})
    if state == "pending":
        filters.append({"clock_out": {"$ne": None}, "master_approved_at": None})
    elif state == "approved":
        filters.append({"master_approved_at": {"$ne": None}})
    if search and search.strip():
        term = {"$regex": re.escape(search.strip()), "$options": "i"}
        guards = await db.users.distinct("id", {"role": "employee", "full_name": term})
        sites = await db.sites.distinct("id", {"id": {"$in": allowed_site_ids}, "name": term})
        projects = await db.projects.distinct("id", {"id": {"$in": allowed_project_ids}, "name": term})
        filters.append({"$or": [{"user_id": {"$in": guards}}, {"site_id": {"$in": sites}},
                                {"project_id": {"$in": projects}}]})
    entries, cursor = await inbox.page(
        db.timeclock, audience, "clock_in", limit, before,
        {**GUARD_CLOCK_FIELDS, "user_id": 1, "notes": 1, "selfie_in_media": 1, "selfie_out_media": 1},
        {"$and": filters} if filters else None,
    )
    for entry in entries:
        entry["selfie_captures"] = [
            capture for field, capture in (("selfie_in_media", "clock-in"), ("selfie_out_media", "clock-out"))
            if entry.pop(field, None)
        ]
    await attach_assignment_names(entries, allowed_site_ids, include_guard=True)
    return {"entries": entries, "next_cursor": cursor}


@api.get("/admin/timeclock/{entry_id}/adjustments")
async def manager_time_adjustments(entry_id: str, admin=Depends(require_admin), before: InboxCursor = None):
    entry = await db.timeclock.find_one({"id": entry_id}, {"site_id": 1, "project_id": 1})
    if not entry:
        raise HTTPException(404, "Time entry not found")
    await require_manager_record_access(admin, entry.get("site_id"), entry.get("project_id"))
    return await adjustment_page(entry_id, before, manager=True)


async def notify_attendance(entry, title, session):
    await notif.save_inapp(db, [entry["user_id"]], title, "Open your time record to review the hours.",
                           category="timeclock", timeclock_id=entry["id"], session=session, required=True)


class ApproveTimeIn(BaseModel):
    expected_revision: int = Field(ge=0)


@api.post("/admin/timeclock/{entry_id}/approve")
async def approve_time(entry_id: str, body: ApproveTimeIn, admin=Depends(require_admin)):
    entry = await db.timeclock.find_one({"id": entry_id})
    if not entry:
        raise HTTPException(404, "Time entry not found")
    await require_manager_record_access(admin, entry.get("site_id"), entry.get("project_id"))
    if entry.get("master_approved_at"):
        raise HTTPException(409, "Time entry already approved")
    if entry.get("revision", 0) != body.expected_revision:
        raise HTTPException(409, "Time entry changed. Review the latest hours.")
    hours = entry.get("hours_worked")
    if not entry.get("clock_out") or hours is None or not 0 <= hours <= 24:
        raise HTTPException(409, "Complete the shift and verify its hours first.")
    guard = await db.users.find_one({"id": entry["user_id"]}, {"full_name": 1, "licence_number": 1})
    if not guard or not guard.get("full_name"):
        raise HTTPException(409, "Check the employee record first.")
    project = await db.projects.find_one({"id": entry["project_id"]}) if entry.get("project_id") else None
    site = await db.sites.find_one({"id": entry["site_id"]}) if entry.get("site_id") else None
    approved_at = iso(now_utc())

    async def approve(session):
        await require_manager_record_access(admin, entry.get("site_id"), entry.get("project_id"), session=session)
        result = await db.timeclock.update_one(
            {"id": entry_id, "revision": entry.get("revision"), "master_approved_at": None},
            {"$set": {"master_approved_at": approved_at}, "$inc": {"revision": 1}}, session=session)
        if not result.matched_count:
            raise HTTPException(409, "Time entry changed. Refresh your timeclock.")
        # This counter serializes commits so a reader can safely resume after its last sequence.
        counter = await db.master_counters.find_one_and_update(
            {"_id": "approved"}, {"$inc": {"value": 1}}, upsert=True,
            return_document=ReturnDocument.AFTER, session=session)
        await db.master_approvals.insert_one({
            "sequence": counter["value"], "entry_id": entry_id, "guard_id": entry["user_id"],
            "approved_by": admin["id"], "approved_at": approved_at,
            "guard_name": guard["full_name"], "licence_number": guard.get("licence_number"),
            "project": (project or site or {}).get("name"), "clock_in": entry["clock_in"],
            "clock_out": entry["clock_out"], "hours": entry["hours_worked"],
        }, session=session)

        await notify_attendance(entry, "Hours approved", session)

    await schedules.run(approve)
    return {"approved_at": approved_at}


@api.get("/control/master-approvals/{after}")
async def master_approvals(after: int, _actor=Depends(require_control_panel)):
    if not 0 <= after <= 9007199254740991:
        raise HTTPException(422, "Invalid approval cursor")

    async def read_page(session):
        # Freeze the counter and records together, including the previously
        # delivered approval so the panel can detect a divergent restore.
        counter = await db.master_counters.find_one({"_id": "approved"}, session=session)
        latest = counter["value"] if counter else 0
        tail = await db.master_approvals.find_one(
            {}, {"sequence": 1}, sort=[("sequence", -1)], session=session)
        if latest != (tail["sequence"] if tail else 0):
            raise HTTPException(503, "Approval counter and history disagree")
        if after > latest:
            raise HTTPException(409, "Approval history is behind the panel")
        first, last = max(after, 1), min(after + 100, latest)
        fields = {key: 1 for key in ("sequence", "entry_id", "guard_id", "approved_by", "approved_at",
                                    "guard_name", "licence_number", "project", "clock_in", "clock_out", "hours")}
        page = await db.master_approvals.find(
            {"sequence": {"$gte": first, "$lte": last}}, {**fields, "_id": 0}, session=session
        ).sort("sequence", 1).to_list(101)
        if [row["sequence"] for row in page] != list(range(first, last + 1)):
            raise HTTPException(503, "Approval history is incomplete")
        return {"checkpoint": page[0] if after else None, "rows": page[1:] if after else page,
                "latest_sequence": latest, "more": last < latest}

    return await schedules.run(read_page)


@api.put("/admin/timeclock/{entry_id}")
async def admin_update_timeclock(entry_id: str, body: AdminUpdateTimeclockIn, admin=Depends(require_admin)):
    update = {k: v for k, v in body.model_dump().items() if v is not None}
    expected_revision = update.pop("expected_revision", None)
    if not update:
        raise HTTPException(400, "No fields to update")
    current = await db.timeclock.find_one({"id": entry_id})
    if not current:
        raise HTTPException(404, "Timeclock entry not found")
    await require_manager_record_access(admin, current.get("site_id"), current.get("project_id"))
    if current.get("master_approved_at"):
        raise HTTPException(409, "Approved time is locked. Submit corrections through the Master Timesheet.")
    if expected_revision != current.get("revision", 0):
        raise HTTPException(409, "Time entry changed. Reopen the latest entry.")
    reason = (update.get("notes") or "").strip()
    if not reason:
        raise HTTPException(422, "Enter the reason for this adjustment.")
    update["notes"] = reason
    if "hours_worked" in update and ("clock_in" in update or "clock_out" in update):
        raise HTTPException(422, "Adjust the clock times or the worked hours separately.")
    if "hours_worked" in update and not current.get("clock_out"):
        raise HTTPException(422, "Clock out before adjusting worked hours.")

    def snapshot(record):
        return {key: record.get(key) for key in ("clock_in", "clock_out", "hours_worked", "breaks")}

    before = snapshot(current)
    now = now_utc()
    if "clock_in" in update or "clock_out" in update:
        merged = {**current, **update}
        try:
            start = parse_datetime_utc(merged["clock_in"])
            end = parse_datetime_utc(merged["clock_out"]) if merged.get("clock_out") else None
            if "clock_in" in update:
                update["clock_in"] = iso(start)
            if "clock_out" in update:
                if not end:
                    raise HTTPException(422, "Clock-out cannot be empty")
                update["clock_out"] = iso(end)
            if start > now or (end and end > now):
                raise HTTPException(422, "Recorded clock times cannot be in the future.")
            if end and end <= start:
                raise HTTPException(422, "Clock-out must be after clock-in")
            breaks = [dict(br) for br in current.get("breaks") or []]
            last_end = start
            break_seconds = 0.0
            for br in breaks:
                if not br.get("end") and end:
                    br["end"] = iso(end)
                    update["breaks"] = breaks
                break_start = parse_datetime_utc(br["start"])
                break_end = parse_datetime_utc(br["end"]) if br.get("end") else now
                if break_start < last_end or break_end > (end or now) or break_end < break_start:
                    raise HTTPException(422, "Breaks must be in order and within the corrected time entry.")
                break_seconds += (break_end - break_start).total_seconds()
                last_end = break_end
            if end:
                update["hours_worked"] = round(((end - start).total_seconds() - break_seconds) / 3600, 2)
                if not 0 <= update["hours_worked"] <= 24:
                    raise HTTPException(422, "Check the clock times and breaks. Worked hours must be between 0 and 24.")
        except (KeyError, TypeError, ValueError, OverflowError, AttributeError):
            raise HTTPException(422, "Check the clock times and recorded breaks.")
    after = snapshot({**current, **update})
    time_changed = before != after
    if not time_changed and current.get("notes") == reason:
        raise HTTPException(422, "No changes to save.")
    update.update({"manually_adjusted": True, "adjusted_by": admin["id"], "adjusted_at": iso(now)})

    async def adjust(session):
        await require_manager_record_access(admin, current.get("site_id"), current.get("project_id"), session=session)
        await schedules.update_clock(current, update, session)
        await db.timeclock_adjustments.insert_one({
            "id": str(uuid.uuid4()), "entry_id": entry_id, "revision": expected_revision + 1,
            "changed_by": admin["id"], "changed_by_name": admin.get("full_name") or "Manager",
            "changed_at": iso(now), "reason": reason, "previous_note": current.get("notes"),
            "time_changed": time_changed, "before": before, "after": after,
        }, session=session)
        if time_changed:
            await notify_attendance(current, "Time entry adjusted", session)
        return await db.timeclock.find_one(
            {"id": entry_id}, {**GUARD_CLOCK_FIELDS, "user_id": 1, "notes": 1}, session=session,
        )

    return await schedules.run(adjust)


@api.get("/admin/timeclock/{entry_id}/selfies/{capture}")
async def admin_get_timeclock_selfie(
    entry_id: str,
    capture: Literal["clock-in", "clock-out"],
    admin=Depends(require_admin),
):
    entry = await db.timeclock.find_one({"id": entry_id}, {"_id": 0})
    if not entry:
        raise HTTPException(404, "Timeclock entry not found")
    await require_manager_record_access(admin, entry.get("site_id"), entry.get("project_id"))
    media = entry.get("selfie_in_media" if capture == "clock-in" else "selfie_out_media")
    if not media:
        raise HTTPException(404, "Selfie not found")
    extension = mimetypes.guess_extension(media.get("content_type") or "") or ".img"
    return await private_media_response(media, f"{entry_id}-{capture}{extension}")


# ============================================================
# SOS / PANIC
# ============================================================

@api.post("/sos", status_code=201)
async def trigger_sos(body: SOSIn, user=Depends(get_current_user)):
    if (body.latitude is None) != (body.longitude is None):
        raise HTTPException(422, "latitude and longitude must be supplied together")
    request_id = str(body.request_id or uuid.uuid4())
    scope = {"user_id": user["id"], "request_id": request_id}

    async def previous(session=None):
        existing = await db.sos_alerts.find_one(
            scope, {"_id": 0, "request_id": 0, "acknowledged_by": 0, "resolved_by": 0}, session=session,
        )
        if existing and any(existing.get(key) != getattr(body, key) for key in ("latitude", "longitude", "message")):
            raise HTTPException(409, "This SOS request already has different details.")
        return existing

    async def record(session):
        existing = await previous(session)
        if existing:
            return existing
        return await record_sos(body, user, request_id, session)

    try:
        alert = await schedules.run(record)
        if alert.get("dispatch") != "queued":
            logger.error("SOS %s external notification unavailable (%s)", alert["id"], alert.get("dispatch"))
        else:
            logger.warning("SOS alert recorded: %s", alert["id"])
        alert.pop("acknowledged_by", None)
        return alert
    except DuplicateKeyError:
        # A concurrent retry can lose the unique-index race. Only return the
        # committed record owned by this caller, never another guard's alert.
        existing = await previous()
        if existing:
            return existing
        raise


async def record_sos(body, user, request_id, session):
    alert_id = str(uuid.uuid4())
    now = now_utc()
    location_available = body.latitude is not None and body.longitude is not None
    location_text = (
        f"{body.latitude:.5f},{body.longitude:.5f}"
        if location_available else "unavailable"
    )
    active_timeclock = await db.timeclock.find_one(
        {"user_id": user["id"], "clock_out": None},
        {"_id": 0, "site_id": 1, "project_id": 1}, session=session,
    )
    site_id = (active_timeclock or {}).get("site_id")
    project_id = (active_timeclock or {}).get("project_id")
    alert = {
        "id": alert_id,
        "user_id": user["id"],
        "user_name": user["full_name"],
        "employee_number": user.get("employee_number"),
        "site_id": site_id,
        "project_id": project_id,
        "latitude": body.latitude,
        "longitude": body.longitude,
        "location_available": location_available,
        "message": body.message,
        "status": "active",
        "created_at": iso(now),
        "acknowledged_by": None,
        "acknowledged_at": None,
    }
    incident = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "user_name": user["full_name"],
        "type": "incident",
        "site_id": site_id,
        "project_id": project_id,
        "description": _SOS_INCIDENT_DESCRIPTION,
        "severity": "critical",
        "witness_name": None,
        "witness_contact": None,
        "photo_media": [],
        "photo_count": 0,
        "attestation": {
            "source": "sos",
            "user_id": user["id"],
            "user_name": user["full_name"],
            "attested_at": iso(now),
        },
        "status": "open",
        "sos_alert_id": alert_id,
        "created_at": iso(now),
        "audit_trail": [],
    }
    admins = await managers_with_permission_for_assignment(
        "sos.manage", {"id": 1, "email": 1, "phone": 1, "_id": 0},
        site_id=site_id, project_id=project_id, session=session,
    )
    admin_ids = [a["id"] for a in admins]
    # SOS is critical, but only active managers explicitly assigned SOS access
    # may receive precise guard location or contact details.
    sos_html = notif.email_template(
        f"🆘 SOS ALERT — {user['full_name']}",
        [
            "EMERGENCY — Guard needs immediate assistance.",
            f"Guard: {user['full_name']} (#{user.get('employee_number', 'N/A')})",
            f"GPS: {location_text}",
            f"Message: {body.message or 'No message provided'}",
            f"Time: {iso(now)}",
        ],
    )
    sms_body = (
        f"🆘 SOS ALERT: {user['full_name']} needs help. "
        f"GPS: {location_text}. "
        f"{body.message or 'Immediate assistance required.'}"
    )
    # One bulk insert keeps the number of database round trips independent
    # of team size. Provider calls happen only in the worker after commit.
    jobs = []
    for admin in ([] if notif.STAGING else admins):
        if admin.get("email"):
            jobs.append(job_document("email", {
                "to": admin["email"], "subject": f"🆘 SOS ALERT — {user['full_name']}", "html": sos_html, "text": "",
            }, f"sos:{alert_id}:email:{admin['id']}"))
        if admin.get("phone"):
            jobs.append(job_document("sms", {"to": admin["phone"], "body": sms_body},
                                     f"sos:{alert_id}:sms:{admin['id']}"))
    alert["dispatch"] = "queued" if jobs else "portal_only" if admins else "unassigned"
    await db.sos_alerts.insert_one({**alert, "request_id": request_id}, session=session)
    await db.incidents.insert_one(incident, session=session)
    if jobs:
        await db.notification_jobs.insert_many(jobs, session=session)
    await notif.save_inapp(db, admin_ids, "SOS recorded", "Review active alerts in the Manager Portal.",
                           category="sos", session=session, required=True)
    await notif.save_inapp(db, [user["id"]], "SOS recorded",
                           "No authorized supervisor is assigned." if not admins else "Supervisor acknowledgement pending.",
                           category="sos", session=session, required=True, sos_alert_id=alert_id)
    return alert


@api.get("/sos/{alert_id}/status")
async def own_sos_status(alert_id: str, user=Depends(get_current_user)):
    alert = await db.sos_alerts.find_one(
        {"id": alert_id, "user_id": user["id"]},
        {"_id": 0, "status": 1, "acknowledged_at": 1, "resolved_at": 1, "dispatch": 1,
         "created_at": 1, "location_available": 1},
    )
    if not alert:
        raise HTTPException(404, "Alert not found")
    return alert


@api.get("/sos/active")
async def list_sos_active(admin=Depends(require_admin)):
    allowed_site_ids = await assigned_site_ids(admin, include_inactive=True)
    allowed_project_ids = await assigned_project_ids(admin, include_inactive=True)
    access_filter = manager_record_filter(allowed_site_ids, allowed_project_ids, allow_unassigned=True)
    alerts = await db.sos_alerts.find(
        {"$and": [access_filter, {"status": {"$in": ["active", "acknowledged"]}}]}, {"_id": 0, "request_id": 0}
    ).sort("created_at", -1).to_list(None)
    uids = list({a["user_id"] for a in alerts})
    if uids:
        um = {u["id"]: u for u in await db.users.find(
            {"id": {"$in": uids}}, {"_id": 0, "id": 1, "full_name": 1},
        ).to_list(None)}
        for a in alerts:
            a["user"] = um.get(a["user_id"])
    return {"alerts": alerts}


class SOSHistoryRequest(BaseModel, extra="forbid"):
    query: str = Field(default="", max_length=120)
    response: Literal["all", "acknowledged", "direct"] = "all"
    day: Optional[date] = None
    before: Optional[str] = Field(default=None, min_length=1, max_length=100)
    limit: int = Field(default=25, ge=1, le=100, strict=True)


@api.post("/sos/history/directory")
async def resolved_sos_directory(body: SOSHistoryRequest, admin=Depends(require_admin)):
    # Keep guard names, employee identifiers and message searches out of URLs.
    allowed_site_ids = await assigned_site_ids(admin, include_inactive=True)
    allowed_project_ids = await assigned_project_ids(admin, include_inactive=True)
    access = manager_record_filter(allowed_site_ids, allowed_project_ids, allow_unassigned=True)
    criteria = {}
    if body.query.strip():
        pattern = {"$regex": re.escape(body.query.strip()), "$options": "i"}
        criteria["$or"] = [{key: pattern} for key in ("user_name", "employee_number", "message")]
    if body.response != "all":
        criteria["acknowledged_at"] = {"$ne": None} if body.response == "acknowledged" else None
    if body.day:
        if not 1901 <= body.day.year <= 9998:
            raise HTTPException(422, "Select a valid alert date.")
        start = datetime.combine(body.day, datetime.min.time(), SCHEDULE_ZONE)
        criteria["created_at"] = {
            "$gte": iso(start.astimezone(timezone.utc)),
            "$lt": iso((start + timedelta(days=1)).astimezone(timezone.utc)),
        }
    alerts, cursor = await inbox.page(
        db.sos_alerts, {**access, "status": "resolved"}, "created_at", body.limit, body.before,
        {"_id": 0, "request_id": 0}, extra=criteria,
    )
    return {"alerts": alerts, "next_cursor": cursor}


@api.get("/sos/history")
async def sos_history(admin=Depends(require_admin), limit: InboxLimit = 100, before: InboxCursor = None):
    return await resolved_sos_directory(SOSHistoryRequest(limit=limit, before=before), admin)


async def update_sos(alert_id, admin, *, resolve):
    async def record(session):
        alert = await db.sos_alerts.find_one({"id": alert_id}, {"_id": 0}, session=session)
        if not alert:
            raise HTTPException(404, "Alert not found")
        await require_manager_record_access(
            admin, alert.get("site_id"), alert.get("project_id"), allow_unassigned=True, session=session,
        )
        state = "resolved" if resolve else "acknowledged"
        if alert["status"] == state and alert.get(state + "_by") == admin["id"]:
            return {state: True}
        allowed = ["active", "acknowledged"] if resolve else ["active"]
        result = await db.sos_alerts.update_one(
            {"id": alert_id, "status": {"$in": allowed}},
            {"$set": {"status": state, state + "_by": admin["id"], state + "_at": iso(now_utc())}},
            session=session,
        )
        if not result.matched_count:
            raise HTTPException(409, "The alert status changed. Refresh to see the latest response.")
        recipients = [alert["user_id"]]
        await notif.save_inapp(
            db, recipients, "SOS closed" if resolve else "SOS acknowledged",
            "A supervisor closed your alert." if resolve else "A supervisor acknowledged your SOS.",
            category="sos", session=session, required=True, sos_alert_id=alert_id,
        )
        await enqueue_job(db, "push", {"recipients": recipients}, f"alert-status:{alert_id}:{state}", session=session)
        return {state: True}

    return await schedules.run(record)


@api.post("/sos/{alert_id}/acknowledge")
async def acknowledge_sos(alert_id: str, admin=Depends(require_admin)):
    return await update_sos(alert_id, admin, resolve=False)


@api.post("/sos/{alert_id}/resolve")
async def resolve_sos(alert_id: str, admin=Depends(require_admin)):
    return await update_sos(alert_id, admin, resolve=True)


# ============================================================
# INCIDENT LIFECYCLE
# ============================================================

_INCIDENT_STATUSES = {*_OPEN_INCIDENTS, "resolved", "closed"}


@api.patch("/incidents/{inc_id}/status")
async def update_incident_status(inc_id: str, body: IncidentStatusIn, admin=Depends(require_admin)):
    return await apply_incident_review(inc_id, body, admin)


async def apply_incident_review(inc_id: str, body: IncidentStatusIn, admin: dict, review_notes: Optional[str] = None):
    if body.status not in _INCIDENT_STATUSES:
        raise HTTPException(400, f"Invalid status. Must be one of: {', '.join(_INCIDENT_STATUSES)}")
    inc = await db.incidents.find_one(
        {"id": inc_id},
        _INCIDENT_DETAIL,
    )
    if not inc:
        raise HTTPException(404, "Incident not found")
    await require_manager_record_access(
        admin, inc.get("site_id"), inc.get("project_id"), allow_unassigned=True,
    )
    revision = inc.get("revision", 0)
    if body.expected_revision != revision:
        raise HTTPException(409, "The incident changed. Reopen the report before reviewing it.")
    note = (body.note or "").strip()
    private = (review_notes or body.internal_note or "").strip()
    reassign = "assigned_to" in body.model_fields_set and body.assigned_to != inc.get("assigned_to")
    publish = body.status != inc.get("status") or bool(note)
    if not publish and not reassign and not private:
        raise HTTPException(422, "Choose a change or enter a note.")
    stamp = iso(now_utc())
    actor = admin.get("full_name") or "Manager"

    async def review(session):
        await require_manager_record_access(
            admin, inc.get("site_id"), inc.get("project_id"), allow_unassigned=True, session=session,
        )
        update = {"status": body.status, "updated_at": stamp, "last_updated_by": admin["id"],
                  "reviewed_by": admin["id"], "reviewed_at": stamp}
        internal = {"ts": stamp, "by": actor, "by_id": admin["id"], "revision": revision + 1}
        if private:
            update["review_notes"] = private
            internal["note"] = private
        if reassign:
            name = None
            if body.assigned_to:
                eligible = await incident_reviewers(inc, session)
                manager = next((item for item in eligible if item["id"] == body.assigned_to), None)
                if not manager:
                    raise HTTPException(409, "Choose an active reviewer with access to this assignment.")
                name = manager.get("full_name") or "Manager"
            update.update(assigned_to=body.assigned_to, assigned_name=name)
            internal.update(previous_owner=inc.get("assigned_to"), assigned_to=body.assigned_to, assigned_name=name)
        events = {}
        if private or reassign:
            history = [internal]
            if inc.get("review_notes") and not inc.get("internal_history"):
                history.insert(0, {"ts": inc.get("reviewed_at"), "by": "Previous reviewer",
                                   "note": inc["review_notes"], "revision": revision})
            events["internal_history"] = {"$each": history}
        if publish:
            events["audit_trail"] = {"ts": stamp, "by": actor, "status": body.status, "note": note or None}
        result = await db.incidents.find_one_and_update(
            {"id": inc_id, "revision": inc.get("revision")},
            {"$set": update, "$push": events, "$inc": {"revision": 1}},
            projection=_INCIDENT_DETAIL, return_document=ReturnDocument.AFTER, session=session,
        )
        if not result:
            raise HTTPException(409, "The incident changed. Reopen the report before reviewing it.")
        if publish:
            label = body.status.replace("_", " ")
            await notif.save_inapp(
                db, [inc["user_id"]], f"Incident {label.title()}",
                f"Your report is now {label}. {note}".strip(),
                category="incident", link=f"/incidents/{inc_id}", session=session, required=True,
            )
            if body.status == "resolved" and inc.get("status") != "resolved":
                await enqueue_job(db, "push", {"recipients": [inc["user_id"]]},
                                  f"incident:{inc_id}:review:{revision + 1}", session=session)
        return protect_sos_details(result)

    return await schedules.run(review)


@api.get("/incidents/{inc_id}")
async def get_incident(inc_id: str, user=Depends(get_current_user)):
    manager = user["role"] == "admin"
    q: dict = {"id": inc_id}
    if manager:
        enforce_manager_permission(user, "incidents.manage")
    else:
        q["user_id"] = user["id"]
    inc = await db.incidents.find_one(q, _INCIDENT_LIST if manager else _GUARD_INCIDENT)
    if not inc:
        raise HTTPException(404, "Incident not found")
    if manager:
        await require_manager_record_access(
            user, inc.get("site_id"), inc.get("project_id"), allow_unassigned=True,
        )
        inc["photo_ids"] = [m["id"] for m in inc.pop("photo_media", None) or [] if m.get("id")]
        inc["reviewers"] = await incident_reviewers(inc)
        await attach_assignment_names([inc], await assigned_site_ids(user, include_inactive=True))
    return protect_sos_details(inc)


# ============================================================
# LIVE GPS TRACKING
# ============================================================

@api.post("/timeclock/location-ping")
async def location_ping(body: LocationPingIn, user=Depends(get_current_user)):
    async def record(session):
        ts = iso(now_utc())
        # Write the same user document as the preference change. A racing ping
        # must retry with fresh consent before it can update either collection.
        consent = await db.users.update_one(
            {"id": user["id"], "role": "employee", "access_status": {"$in": ["active", None]},
             "preferences.location_sharing": {"$in": [True, None]}},
            {"$inc": {"location_revision": 1}}, session=session,
        )
        if not consent.matched_count:
            raise HTTPException(403, "Live location sharing is disabled")
        # A queued phone update cannot cross a clock-out or follow a new login.
        result = await db.timeclock.update_one(
            {"id": body.timeclock_id, "user_id": user["id"], "clock_out": None},
            {"$set": {"last_ping_lat": body.latitude, "last_ping_lng": body.longitude,
                      "last_ping_accuracy_m": body.accuracy_m, "last_ping_ts": ts}},
            session=session,
        )
        if not result.matched_count:
            raise HTTPException(409, "Duty tracking ended")
        await db.location_pings.insert_one(
            {**body.model_dump(), "user_id": user["id"], "ts": ts}, session=session,
        )

    await schedules.run(record)
    return {"ok": True}


@api.get("/ops/live-locations")
async def live_locations(admin=Depends(require_admin)):
    """A project can limit location access even if its parent site is shared."""
    site_ids = await assigned_site_ids(admin)
    project_ids = await assigned_project_ids(admin)
    active_entries = await db.timeclock.find(
        {"clock_out": None, **manager_record_filter(site_ids, project_ids)},
        {"_id": 0, "user_id": 1, "site_id": 1, "project_id": 1, "clock_in": 1,
         "clock_in_lat": 1, "clock_in_lng": 1, "last_ping_lat": 1, "last_ping_lng": 1,
         "last_ping_ts": 1, "last_ping_accuracy_m": 1},
    ).to_list(None)
    if not active_entries:
        return {"guards": []}
    uids = list({e["user_id"] for e in active_entries})
    users = {u["id"]: u async for u in db.users.find(
        {"id": {"$in": uids}, "role": "employee", "preferences.location_sharing": {"$in": [True, None]},
         "access_status": {"$in": ["active", None]}},
        {"_id": 0, "id": 1, "full_name": 1},
    )}
    names = {"_id": 0, "id": 1, "name": 1}
    sites = {s["id"]: s async for s in db.sites.find({"id": {"$in": site_ids}}, names)}
    projects = {p["id"]: p async for p in db.projects.find({"id": {"$in": project_ids}}, names)}
    guards = []
    for entry in active_entries:
        ud = users.get(entry["user_id"])
        if not ud:
            continue
        last_ts = entry.get("last_ping_ts") or entry.get("clock_in")
        try:
            age = (now_utc() - parse_datetime_utc(last_ts)).total_seconds()
            stale = not 0 <= age <= 900
        except (TypeError, ValueError, AttributeError, OverflowError):
            stale = True
        guards.append({
            "user_id": entry["user_id"], "full_name": ud.get("full_name"),
            "site": sites.get(entry.get("site_id")) if not entry.get("project_id") else None,
            "project": projects.get(entry.get("project_id")),
            "clock_in": entry.get("clock_in"),
            "last_lat": entry.get("last_ping_lat", entry.get("clock_in_lat")),
            "last_lng": entry.get("last_ping_lng", entry.get("clock_in_lng")),
            "accuracy_m": entry.get("last_ping_accuracy_m"),
            "last_ping_ts": entry.get("last_ping_ts"), "stale": stale,
        })
    return {"guards": guards}


# ============================================================
# SHIFT SWAP MARKETPLACE
# ============================================================

async def swap_guard(user=Depends(get_current_user)):
    if user.get("role") != "employee":
        raise HTTPException(403, "Employee access required")
    return user


def _swap_active(row, now):
    try:
        return parse_datetime_utc(row["end"]) > now
    except (AttributeError, TypeError, ValueError, OverflowError, KeyError):
        return False


def _check_swap_time(row):
    if not _swap_active(row, scheduling.claim_time()):
        raise HTTPException(409, "This shift has ended or its end time is unavailable.")


async def _notify_swap_managers(swap, session, *, offered=False):
    managers = await managers_with_permission_for_assignment(
        "scheduling.manage", {"id": 1, "_id": 0}, swap.get("site_id"), swap.get("project_id"), session=session,
    )
    if managers:
        await notif.save_inapp(
            db, [manager["id"] for manager in managers],
            "Swap volunteer" if offered else "Shift swap requested",
            "A shift swap is awaiting approval." if offered else "Review pending swaps in the Manager Portal.",
            category="swap", required=True, session=session,
        )


@api.post("/shifts/{shift_id}/request-swap", status_code=201)
async def request_swap(shift_id: str, body: SwapRequestIn, user=Depends(swap_guard)):
    shift = await db.shifts.find_one({"id": shift_id, "user_id": user["id"]})
    if not shift:
        raise HTTPException(404, "Shift not found or not yours")
    if shift.get("status") not in ("scheduled",):
        raise HTTPException(400, "Only scheduled shifts can be swapped")
    _check_swap_time(shift)
    if body.expected_revision is not None:
        check_shift_revision(shift, body.expected_revision)
    existing = await db.shift_swaps.find_one({"shift_id": shift_id, "status": {"$in": ["open", "accepted", "processing"]}})
    if existing:
        raise HTTPException(400, "A swap request for this shift already exists")
    site = None
    project = None
    if shift.get("site_id"):
        site = await db.sites.find_one({"id": shift["site_id"]}, {"_id": 0, "name": 1, "id": 1})
    if shift.get("project_id"):
        project = await db.projects.find_one({"id": shift["project_id"]}, {"_id": 0, "name": 1, "id": 1})
    swap = {
        "id": str(uuid.uuid4()),
        "shift_id": shift_id,
        "requester_id": user["id"],
        "requester_name": user["full_name"],
        "site_id": shift.get("site_id"),
        "site_name": site["name"] if site else None,
        "project_id": shift.get("project_id"),
        "project_name": project["name"] if project else None,
        "start": shift["start"],
        "end": shift["end"],
        "role": shift.get("role"),
        "pay_rate": shift.get("pay_rate"),
        "reason": body.reason,
        "status": "open",
        "active_shift_id": shift_id,
        "volunteer_id": None,
        "volunteer_name": None,
        "created_at": iso(now_utc()),
        "resolved_at": None,
    }
    async def post_swap(session):
        # Serialize the request with clock-in, edits, cancellation and transfer.
        expected = {k: shift.get(k) for k in
                    ("id", "user_id", "status", "start", "end", "site_id", "project_id", "role", "pay_rate")}
        expected["instructions_revision"] = shift.get("instructions_revision")
        _check_swap_time(shift)
        await schedules.check_clock(shift_id, session)
        current = await db.shifts.update_one(
            expected, {"$set": {"last_swap_requested_at": swap["created_at"]}}, session=session)
        if not current.matched_count:
            raise HTTPException(409, "Assignment changed. Refresh your schedule.")
        await db.shift_swaps.insert_one(dict(swap), session=session)
        await _notify_swap_managers(swap, session)

    try:
        await schedules.run(post_swap)
    except DuplicateKeyError as exc:
        raise HTTPException(400, "An active swap request for this shift already exists") from exc
    swap.pop("_id", None)
    swap.pop("active_shift_id", None)
    return swap


_SWAP_FIELDS = {"_id": 0, "id": 1, "start": 1, "end": 1, "role": 1, "status": 1, "pay_rate": 1,
                "site_name": 1, "project_name": 1, "created_at": 1}
_SWAP_PENDING = ["open", "accepted", "processing"]
SwapPageSize = Annotated[int, Query(ge=1, le=100)]


def _swap_end_match(now, *, active):
    # Interpret older offset timestamps as dates too. Missing end dates cannot
    # become actionable requests. Historical decisions keep their actual status.
    end = {"$convert": {"input": "$end", "to": "date", "onError": None, "onNull": None}}
    return {"$expr": {"$gt" if active else "$lte": [end, now]}}


async def _swap_page(criteria, fields, page, size, now, *, view=None):
    recent = "volunteered_at" if view == "offers" else "created_at"
    order = [("start", 1), ("id", 1)] if view == "market" else [(recent, -1), ("id", -1)]
    cursor = db.shift_swaps.find(criteria, fields).sort(order).skip((page - 1) * size).limit(size)
    rows, total = await asyncio.gather(cursor.to_list(size), db.shift_swaps.count_documents(criteria))
    for row in rows:
        if row["status"] in _SWAP_PENDING and not _swap_active(row, now):
            row["status"] = "expired"
    return {"swaps": rows, "total": total, "page": page, "size": size}


@api.get("/shift-swaps")
async def list_shift_swaps(user=Depends(swap_guard), view: Optional[Literal["mine", "offers", "market"]] = None,
                           page: SchedulePage = 1, size: SwapPageSize = 50):
    now = scheduling.claim_time()

    async def read(tab):
        if tab == "mine":
            criteria = {"requester_id": user["id"]}
            fields = {**_SWAP_FIELDS, "reason": 1, "manager_note": 1, "volunteer_name": 1, "shift_id": 1}
        elif tab == "offers":
            criteria = {"volunteer_id": user["id"]}
            fields = {**_SWAP_FIELDS, "offer_id": 1, "shared_note": 1}
        else:
            criteria = {"status": "open", "requester_id": {"$ne": user["id"]}, **_swap_end_match(now, active=True)}
            fields = _SWAP_FIELDS
        return await _swap_page(criteria, fields, page, size, now, view=tab)

    if view:
        return await read(view)
    # Existing installed clients use the original pair of arrays.
    own, market = await asyncio.gather(read("mine"), read("market"))
    return {"own": own["swaps"], "marketplace": market["swaps"], "page": page,
            "own_total": own["total"], "marketplace_total": market["total"]}


@api.post("/shift-swaps/{swap_id}/volunteer")
async def volunteer_swap(swap_id: str, user=Depends(swap_guard)):
    async def offer(session):
        swap = await db.shift_swaps.find_one({"id": swap_id, "status": "open"}, session=session)
        if not swap:
            raise HTTPException(404, "Swap not found or no longer open")
        if swap["requester_id"] == user["id"]:
            raise HTTPException(400, "Cannot volunteer for your own swap")
        _check_swap_time(swap)
        await schedules.check_clock(swap["shift_id"], session)
        await schedules.require_available({"id": swap["shift_id"], "user_id": user["id"],
                                           "start": swap["start"], "end": swap["end"]}, session)
        updated = await db.shift_swaps.find_one_and_update(
            {"id": swap_id, "status": "open"},
            {"$set": {"status": "accepted", "volunteer_id": user["id"], "volunteer_name": user["full_name"],
                      "offer_id": str(uuid.uuid4()), "volunteered_at": iso(now_utc())}},
            return_document=ReturnDocument.AFTER, session=session,
        )
        if not updated:
            raise HTTPException(409, "Another guard already volunteered for this swap")
        await _notify_swap_managers(updated, session, offered=True)
        await notif.swap_notice(db, updated, "volunteer", session)

    await schedules.run(offer)
    return {"volunteered": True}


@api.post("/shift-swaps/{swap_id}/withdraw")
async def withdraw_swap(swap_id: str, body: SwapOfferIn, user=Depends(swap_guard)):
    async def withdraw(session):
        swap = await db.shift_swaps.find_one_and_update(
            {"id": swap_id, "volunteer_id": user["id"], "offer_id": body.offer_id, "status": "accepted",
             **_swap_end_match(scheduling.claim_time(), active=True)},
            {"$set": {"status": "open", "reopened": True},
             "$unset": {"volunteer_id": "", "volunteer_name": "", "offer_id": "", "volunteered_at": ""}},
            session=session,
        )
        if not swap:
            raise HTTPException(409, "The offer has changed. Refresh your swaps.")
        await notif.swap_notice(db, swap, "withdraw", session)

    await schedules.run(withdraw)
    return {"withdrawn": True}


@api.post("/shift-swaps/{swap_id}/cancel")
async def cancel_swap(swap_id: str, user=Depends(swap_guard)):
    async def cancel(session):
        swap = await db.shift_swaps.find_one_and_update(
            {"id": swap_id, "requester_id": user["id"], "status": {"$in": ["open", "accepted"]},
             **_swap_end_match(scheduling.claim_time(), active=True)},
            {"$set": {"status": "cancelled", "resolved_at": iso(now_utc())}, "$unset": {"active_shift_id": ""}},
            session=session,
        )
        if not swap:
            raise HTTPException(404, "Swap not found or cannot be cancelled")
        await notif.swap_notice(db, swap, "cancel", session)

    await schedules.run(cancel)
    return {"cancelled": True}


@api.post("/admin/shift-swaps/{swap_id}/decision")
async def admin_swap_decision(swap_id: str, body: SwapActionIn, admin=Depends(require_admin)):
    if body.action not in ("approve", "reject"):
        raise HTTPException(400, "action must be 'approve' or 'reject'")
    allowed_site_ids = await assigned_site_ids(admin)
    allowed_project_ids = await assigned_project_ids(admin)

    async def decide(session):
        swap = await db.shift_swaps.find_one(
            {"id": swap_id, "status": "accepted",
             **manager_record_filter(allowed_site_ids, allowed_project_ids, scheduling=True)}, session=session,
        )
        if not swap:
            raise HTTPException(404, "Swap not found or not in 'accepted' state")
        _check_swap_time(swap)
        # Older managers may only decide an original offer. A replacement
        # always requires the identity shown when the review was opened.
        if (body.offer_id is not None or swap.get("reopened")) and body.offer_id != swap.get("offer_id"):
            raise HTTPException(409, "The volunteer changed. Review the latest offer.")
        if body.action == "approve":
            current = await db.shifts.find_one(
                {"id": swap["shift_id"], "user_id": swap["requester_id"], "status": "scheduled"},
                session=session,
            )
            if not current or any(current.get(k) != swap.get(k) for k in
                                  ("site_id", "project_id", "start", "end", "pay_rate", "role")):
                raise HTTPException(409, "The assignment changed. Request a new swap.")
            await require_manager_assignment_access(admin, current.get("site_id"), current.get("project_id"))
            await schedules.check_clock(current["id"], session)
            await schedules.require_available({**current, "user_id": swap["volunteer_id"]}, session)
            await schedules.transfer_claim(current, swap["volunteer_id"], session)
            moved = await db.shifts.find_one_and_update(
                {"id": current["id"]},
                {"$set": {"user_id": swap["volunteer_id"], "swapped_from": swap["requester_id"],
                          "instructions_acknowledged": False},
                 "$inc": {"instructions_revision": 1}, "$unset": {"instructions_acknowledged_at": ""}},
                session=session, return_document=ReturnDocument.AFTER,
            )
            await schedule_reminder(db, moved, session)
            await notif.shift_notice(db, current, "outgoing_swap", session)
            await notif.shift_notice(db, moved, "incoming_swap", session)
            for uid in (swap["requester_id"], swap["volunteer_id"]):
                account = await db.users.find_one({"id": uid}, {"phone": 1}, session=session)
                if account and account.get("phone"):
                    await enqueue_job(db, "sms", {
                        "to": account["phone"],
                        "body": f"{COMPANY['display']}: Shift swap approved. Check your latest schedule in the app.",
                    }, f"swap:{swap_id}:approved:sms:{uid}", session=session)
        else:
            await notif.swap_notice(db, swap, "reject", session)
        await db.shift_swaps.update_one(
            {"id": swap_id, "status": "accepted"},
            {"$set": {
                "status": "approved" if body.action == "approve" else "rejected",
                "resolved_at": iso(now_utc()), "approved_by": admin["id"], "manager_note": body.reason,
                "shared_note": body.reason,
            }, "$unset": {"active_shift_id": "", "decision_started_at": "", "decision_started_by": ""}},
            session=session,
        )

    await schedules.run(decide)
    return {"action": body.action}


@api.get("/admin/shift-swaps")
async def admin_list_swaps(admin=Depends(require_admin), status: Optional[str] = None,
                           page: SchedulePage = 1, size: SwapPageSize = 100):
    now = scheduling.claim_time()
    q = manager_record_filter(await assigned_site_ids(admin), await assigned_project_ids(admin), scheduling=True)
    if status == "expired":
        q.update({"status": {"$in": _SWAP_PENDING}, **_swap_end_match(now, active=False)})
    elif status:
        q["status"] = status
        if status in _SWAP_PENDING:
            q.update(_swap_end_match(now, active=True))
    return await _swap_page(q, {"_id": 0, "active_shift_id": 0, "shared_note": 0}, page, size, now)


# ============================================================
# PAYROLL ENGINE
# ============================================================

async def _generate_pay_stub_pdf(record: dict) -> str:
    """Store a new immutable version so concurrent releases never share a file key."""
    filename = f"{record['id']}-{uuid.uuid4().hex}.pdf"
    buffer = io.BytesIO()
    c = pdf_canvas.Canvas(buffer, pagesize=letter)
    width, height = letter
    y = height - 72

    company_size = min(16, 16 * (width - 144) / c.stringWidth(COMPANY["name"], "Helvetica-Bold", 16))
    c.setFont("Helvetica-Bold", company_size)
    c.drawString(72, y, COMPANY["name"])
    y -= 18
    c.setFont("Helvetica", 10)
    c.drawString(72, y, "Pay Stub")
    y -= 30

    c.setFont("Helvetica-Bold", 11)
    c.drawString(72, y, record["user_name"])
    c.drawString(320, y, f"Employee #: {record.get('employee_number') or '-'}")
    y -= 16
    c.setFont("Helvetica", 10)
    c.drawString(72, y, f"Pay period: {record['period_start'][:10]} - {record['period_end'][:10]}")
    y -= 14
    c.drawString(72, y, f"Pay date: {record['pay_date'][:10]}")
    y -= 30

    deductions = record.get("deductions") or []
    withheld = record.get("tax_withheld")
    if withheld is None:
        withheld = round(record["gross"] - record["net"] - sum(d["amount"] for d in deductions), 2)
    rate = record.get("pay_rate", record.get("hourly_rate"))
    rows = [
        ("Regular hours", f"{record.get('hours_regular', 0):.2f}"),
        ("Overtime hours", f"{record.get('hours_overtime', 0):.2f}"),
        ("Hourly rate", f"${rate:.2f}"),
        ("Overtime multiplier", f"{record.get('overtime_multiplier', 1.5):.2f}x"),
        ("Gross pay", f"${record['gross']:.2f}"),
        ("Withholding", f"${withheld:.2f}"),
        *((d["label"], f"${d['amount']:.2f}") for d in deductions),
        ("Net pay", f"${record['net']:.2f}"),
    ]
    if record.get("line_items"):
        rows.append(("Timeclock entries", "Hours"))
        rows.extend((item["date"], f"{item['hours']:.2f}") for item in record["line_items"])
    for label, value in rows:
        if y < 72:
            c.showPage()
            y = height - 72
        c.setFont("Helvetica-Bold" if label in {"Net pay", "Timeclock entries"} else "Helvetica", 10)
        c.drawString(80, y, label[:70])
        c.drawRightString(width - 72, y, value)
        y -= 15

    c.showPage()
    c.save()
    content = buffer.getvalue()
    storage_key = f"paystubs/{filename}"
    await storage.put(storage_key, content, "application/pdf")
    try:
        await db.stored_files.insert_one({
            "id": str(uuid.uuid4()), "category": "paystubs", "stored_name": filename,
            "owner_id": record["user_id"], "original_name": f"paystub-{record['pay_date'][:10]}.pdf",
            "sha256": hashlib.sha256(content).hexdigest(),
            "content_type": "application/pdf", "byte_size": len(content), "created_at": iso(now_utc()),
        })
    except Exception:
        await storage.delete(storage_key)
        raise
    return f"/api/files/paystubs/{filename}"


@api.post("/admin/payroll/calculate", status_code=201)
async def calculate_payroll(body: PayrollCalculateIn, admin=Depends(require_admin)):
    user = await db.users.find_one({"id": body.user_id, "role": "employee"}, {"_id": 0, "full_name": 1, "employee_number": 1})
    if not user:
        raise HTTPException(404, "Guard not found")
    validate_payroll_period(body.period_start, body.period_end, body.pay_date)
    period_key = payroll_period_key(body.user_id, body.period_start, body.period_end)
    if await db.payroll.find_one({
        "status": {"$ne": "cancelled"},
        "user_id": body.user_id,
        "period_start": {"$regex": f"^{re.escape(body.period_start[:10])}"},
        "period_end": {"$regex": f"^{re.escape(body.period_end[:10])}"},
    }, {"_id": 1}):
        raise HTTPException(409, "A payroll record already exists for this guard and period")
    record = {
        "id": str(uuid.uuid4()), "user_id": body.user_id, "period_key": period_key, "revision": 0,
        "user_name": user["full_name"], "employee_number": user.get("employee_number"),
        "period_start": body.period_start[:10], "period_end": body.period_end[:10],
        "pay_date": body.pay_date[:10], "time_zone": body.time_zone,
        "overtime_threshold": body.overtime_threshold, "pay_rate": body.hourly_rate,
        "overtime_multiplier": body.overtime_multiplier, "tax_rate": body.tax_rate,
        "status": "submitted", "pay_stub_url": None, "created_at": iso(now_utc()), "created_by": admin["id"],
    }

    async def calculate(session):
        source = await clock_source(db, record, session)
        calculated = {**record, **source, **clock_amounts(record, source)}
        await db.payroll.insert_one(calculated, session=session)
        calculated.pop("_id", None)
        calculated.pop("clock_entry_ids")
        return calculated

    try:
        return await schedules.run(calculate)
    except DuplicateKeyError as exc:
        raise HTTPException(409, "A payroll run already includes this period or one of its time entries.") from exc


class RefreshPayrollIn(BaseModel):
    expected_revision: int = Field(ge=0, strict=True)


@api.post("/admin/payroll/{payroll_id}/refresh-hours")
async def refresh_payroll_hours(payroll_id: str, body: RefreshPayrollIn, admin=Depends(require_admin)):
    async def refresh(session):
        current = await db.payroll.find_one({"id": payroll_id}, session=session)
        if not current:
            raise HTTPException(404, "Payroll record not found")
        if body.expected_revision != current.get("revision", 0):
            raise HTTPException(409, "Payroll changed. Reopen the entry before refreshing.")
        if current["status"] not in ("submitted", "under_review") or not current.get("line_items"):
            raise HTTPException(409, "Only calculated payroll drafts can refresh their hours.")
        source = await clock_source(db, current, session)
        amounts = clock_amounts(current, source)
        changed = iso(now_utc())
        audit = {"action": "refresh_hours", "at": changed, "by": admin["id"],
                 "previous": {key: current.get(key) for key in
                              ("hours_regular", "hours_overtime", "gross", "net", "shifts_count")},
                 "revision": body.expected_revision + 1}
        result = await db.payroll.find_one_and_update(
            revision_filter(current),
            {"$set": {**source, **amounts, "updated_at": changed, "updated_by": admin["id"]},
             "$inc": {"revision": 1}, "$push": {"history": audit}},
            projection={"_id": 0, "clock_entry_ids": 0}, return_document=ReturnDocument.AFTER, session=session)
        if not result:
            raise HTTPException(409, "Payroll changed. Refresh before editing.")
        return result

    try:
        return await schedules.run(refresh)
    except DuplicateKeyError as exc:
        raise HTTPException(409, "Another payroll run includes one of the time entries.") from exc


@api.get("/payroll/{period_id}/stub")
async def payroll_stub(period_id: str, user=Depends(get_current_user)):
    q: dict = {"id": period_id}
    if user["role"] == "admin":
        enforce_manager_permission(user, "payroll.manage")
    else:
        q["user_id"] = user["id"]
        q["status"] = {"$ne": "cancelled"}
    employee = user["role"] != "admin"
    period = await db.payroll.find_one(q, GUARD_FIELDS if employee else {"_id": 0, "clock_entry_ids": 0, "import_shift_keys": 0})
    if not period:
        raise HTTPException(404, "Payroll period not found")
    if employee:
        if period.get("status") not in FINAL:
            period["company_name"] = COMPANY["name"]
        return guard_period(period)
    return period


# ============================================================
# COMPLIANCE / CREDENTIAL MANAGEMENT
# ============================================================

# The printed expiry day is inclusive. An Ontario licence must have the
# same status on the server and on phones outside the issuing time zone.
CREDENTIAL_ZONE = ZoneInfo("America/Toronto")
LICENCE_STATES = ("expired", "expiring_soon", "expiring", "unknown", "valid")


def _credential_today(now: datetime | None = None) -> date:
    return (now or now_utc()).astimezone(CREDENTIAL_ZONE).date()


def _expiry_days(value: str | None, today: date) -> int | None:
    if not isinstance(value, str):
        return None
    try:
        # Preserve the date component of legacy ISO timestamps.
        day = date.fromisoformat(value[:10])
        if day.isoformat() != value[:10]:
            return None
        if len(value) > 10:
            if value[10] not in ("T", " "):
                return None
            datetime.fromisoformat(value)
        return (day - today).days
    except ValueError:
        return None


def _expiry_status(days: int | None) -> str:
    if days is None:
        return "unknown"
    if days < 0:
        return "expired"
    if days <= 30:
        return "expiring_soon"
    if days <= 60:
        return "expiring"
    return "valid"


def _compliance_status(expiry_iso: str) -> str:
    return _expiry_status(_expiry_days(expiry_iso, _credential_today()))


async def _wallet_documents(user_id: str, today: date):
    docs = []
    cursor = db.wallet_documents.find({"user_id": user_id}, {"_id": 0}).sort([("created_at", -1), ("id", 1)])
    async for doc in cursor:
        days = _expiry_days(doc.get("expiry"), today)
        status = _expiry_status(days)
        docs.append({**doc, "status": status, "compliance_status": status, "days_until_expiry": days})
    return docs


async def _credential_summary(user: dict):
    today = _credential_today()
    docs = await _wallet_documents(user["id"], today)
    number, expiry = user.get("licence_number"), user.get("licence_expiry")
    days = _expiry_days(expiry, today)
    licence = None
    if number or expiry:
        licence = {"type": "security_licence", "name": "Security licence on file", "number": number,
                   "expiry": expiry, "compliance_status": _expiry_status(days), "days_until_expiry": days}
    statuses = [doc["compliance_status"] for doc in docs]
    # The account licence and an uploaded copy may describe the same credential.
    if licence and not any(d.get("type") == "security_licence" and d.get("number") == number
                           and d["days_until_expiry"] == days for d in docs):
        statuses.append(licence["compliance_status"])
    else:
        licence = None
    overall = next((state for state in LICENCE_STATES if state in statuses), "unknown")
    return {"overall_status": "compliant" if overall == "valid" else overall,
            "documents": docs, "account_licence": licence,
            **{state + "_count": statuses.count(state) for state in LICENCE_STATES}}


@api.get("/compliance/status")
async def my_compliance(user=Depends(get_current_user)):
    return await _credential_summary(user)


class ComplianceRequest(GuardDirectoryRequest):
    status: Literal["all", "expired", "expiring_soon", "expiring", "valid", "unknown"] = "all"


async def _compliance_page(query: str, status: str, page: int, size: int):
    today = _credential_today()
    # Count all matching licences before filtering by status. Keep only IDs
    # for sorting, then fetch details for the requested page.
    groups = {key: [] for key in LICENCE_STATES}
    cursor = db.users.find(_employee_search(query), {"_id": 0, "id": 1, "licence_expiry": 1}).sort(DIRECTORY_ORDER)
    async for guard in cursor:
        days = _expiry_days(guard.get("licence_expiry"), today)
        groups[_expiry_status(days)].append(guard["id"])
    counts = {key: len(rows) for key, rows in groups.items()}
    rows = groups[status] if status != "all" else [item for group in groups.values() for item in group]
    ids = rows[(page - 1) * size:page * size]
    records = {}
    if ids:
        async for guard in db.users.find({"role": "employee", "id": {"$in": ids}}, COMPLIANCE_FIELDS):
            days = _expiry_days(guard.get("licence_expiry"), today)
            records[guard["id"]] = {**guard, "user_id": guard["id"], "licence_status": _expiry_status(days),
                                   "days_until_expiry": days, "expired_docs": 0, "expiring_soon_docs": 0,
                                   "total_docs": 0}
        async for doc in db.wallet_documents.find({"user_id": {"$in": ids}}, {"_id": 0, "user_id": 1, "expiry": 1}):
            record = records.get(doc["user_id"])
            if record:
                record["total_docs"] += 1
                doc_status = _expiry_status(_expiry_days(doc.get("expiry"), today))
                if doc_status in ("expired", "expiring_soon"):
                    record[doc_status + "_docs"] += 1
    return {"guards": [records[uid] for uid in ids if uid in records], "counts": counts,
            "page": page, "size": size, "total": len(rows), "has_more": page * size < len(rows)}


@api.get("/admin/compliance")
async def admin_compliance(admin=Depends(require_admin), page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
                           size: Annotated[int, Query(ge=1, le=200)] = 200):
    return await _compliance_page("", "all", page, size)


@api.post("/admin/compliance/directory")
async def admin_compliance_directory(body: ComplianceRequest, admin=Depends(require_admin)):
    return await _compliance_page(body.query, body.status, body.page, body.size)


@api.post("/wallet/documents", status_code=201)
async def add_wallet_doc(body: WalletDocIn, user=Depends(get_current_user)):
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "type": body.type,
        "name": body.name,
        "number": body.number,
        "expiry": body.expiry,
        "status": _compliance_status(body.expiry),
        "created_at": iso(now_utc()),
    }
    await db.wallet_documents.insert_one(doc)
    doc.pop("_id", None)
    return doc


@api.patch("/wallet/documents/{doc_id}")
async def update_wallet_doc(doc_id: str, body: WalletDocIn, user=Depends(get_current_user)):
    existing = await db.wallet_documents.find_one({"id": doc_id, "user_id": user["id"]})
    if not existing:
        raise HTTPException(404, "Document not found")
    update = {"name": body.name, "number": body.number, "expiry": body.expiry, "type": body.type, "status": _compliance_status(body.expiry), "updated_at": iso(now_utc())}
    await db.wallet_documents.update_one({"id": doc_id}, {"$set": update})
    return await db.wallet_documents.find_one({"id": doc_id}, {"_id": 0})


# ============================================================
# COMMUNITY
# ============================================================
def _serialize_post(p: dict, user_id: str) -> dict:
    likes = p.get("likes") or []
    return {
        "id": p["id"],
        "author_id": p.get("author_id"),
        "author_name": p.get("author_name"),
        "author_handle": p.get("author_handle"),
        "author_photo": p.get("author_photo"),
        "audience": p.get("audience", "All Staff"),
        "type": p.get("type", "post"),
        "title": p.get("title"),
        "body": p.get("body", ""),
        "attachments": p.get("attachments") or [],
        "created_at": p.get("created_at"),
        "like_count": len(likes),
        "liked_by_me": user_id in likes,
        "comments": p.get("comments") or [],
        "comment_count": len(p.get("comments") or []),
        "seen_count": len(p.get("seen_by") or []),
    }


@api.get("/community/posts")
async def list_community_posts(type: Optional[str] = Query(default=None), user=Depends(get_current_user),
                               post_id: Optional[str] = None,
                               limit: Annotated[int, Query(ge=1, le=200)] = 200,
                               before: InboxCursor = None):
    enforce_manager_permission(user, "announcements.manage")
    # A reply can point to an older post outside the latest page.
    query = {"id": post_id, "author_id": user["id"]} if post_id else {}
    if type and type != "all":
        query["type"] = type
    items, cursor = await inbox.page(db.community_posts, query, "created_at", limit, before, {"_id": 0})
    if items:
        await db.community_posts.update_many(
            {"id": {"$in": [p["id"] for p in items]}},
            {"$addToSet": {"seen_by": user["id"]}},
        )
    posts = [_serialize_post(p, user["id"]) for p in items]
    for post, original in zip(posts, items):
        if user["id"] not in (original.get("seen_by") or []):
            post["seen_count"] += 1
    return {"posts": posts, "next_cursor": cursor}


@api.post("/community/posts", status_code=201)
async def create_community_post(body: CommunityPostIn, user=Depends(get_current_user)):
    enforce_manager_permission(user, "announcements.manage")
    if body.audience != "All Staff":
        raise HTTPException(422, "Community posts are visible to all staff. Use Announcements for a site.")
    if body.type != "post" and user.get("role") != "admin":
        raise HTTPException(403, "Only authorized managers can publish official updates")
    if body.type not in ("post", "announcement", "event", "recognition"):
        raise HTTPException(400, "Invalid post type")
    attachments = await _validate_post_attachments(body.attachments, user["id"])
    post = {
        "id": str(uuid.uuid4()),
        "author_id": user["id"],
        "author_name": user["full_name"],
        "author_handle": (user["full_name"] or "").lower().replace(" ", ""),
        "author_photo": user.get("photo_url"),
        "audience": body.audience,
        "type": body.type,
        "title": None,
        "body": body.body,
        "attachments": attachments,
        "created_at": iso(now_utc()),
        "likes": [],
        "comments": [],
        "seen_by": [user["id"]],
    }
    await db.community_posts.insert_one(post)
    return _serialize_post(post, user["id"])


@api.post("/community/posts/{post_id}/like")
async def toggle_like_community_post(post_id: str, user=Depends(get_current_user)):
    enforce_manager_permission(user, "announcements.manage")
    # Decide and apply the toggle atomically, including concurrent devices.
    actor = {"$literal": user["id"]}
    likes = {"$ifNull": ["$likes", []]}
    post = await db.community_posts.find_one_and_update(
        {"id": post_id},
        [{"$set": {"likes": {"$cond": [
            {"$in": [actor, likes]}, {"$setDifference": [likes, [actor]]}, {"$concatArrays": [likes, [actor]]},
        ]}}}],
        return_document=ReturnDocument.AFTER,
    )
    if not post:
        raise HTTPException(404, "Post not found")
    return _serialize_post(post, user["id"])


@api.post("/community/posts/{post_id}/comments", status_code=201)
async def add_community_comment(post_id: str, body: CommunityCommentIn, user=Depends(get_current_user)):
    enforce_manager_permission(user, "announcements.manage")
    comment = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "user_name": user["full_name"],
        "body": body.body,
        "created_at": iso(now_utc()),
    }
    async def save(session):
        post = await db.community_posts.find_one_and_update(
            {"id": post_id}, {"$push": {"comments": comment}}, projection={"_id": 0},
            return_document=ReturnDocument.AFTER, session=session,
        )
        if post is None:
            raise HTTPException(404, "Post not found")
        author = post.get("author_id")
        if author and author != user["id"]:
            await enqueue_job(db, "community_reply", {
                "recipients": [author], "post_id": post_id, "comment_id": comment["id"],
            }, "community-reply:" + comment["id"], session=session)
        return post

    post = await schedules.run(save)
    return _serialize_post(post, user["id"])


@api.delete("/admin/community/posts/{post_id}")
async def admin_delete_community_post(post_id: str, admin=Depends(require_admin)):
    post = await db.community_posts.find_one_and_delete({"id": post_id})
    if not post:
        raise HTTPException(404, "Post not found")
    await asyncio.gather(*[
        _delete_attachment_if_unreferenced(item.get("url", ""))
        for item in post.get("attachments") or []
    ])
    return {"deleted": True}


@api.delete("/community/posts/{post_id}")
async def delete_own_community_post(post_id: str, user=Depends(get_current_user)):
    q = {"id": post_id}
    if user["role"] == "admin":
        enforce_manager_permission(user, "announcements.manage")
    else:
        q["author_id"] = user["id"]
    post = await db.community_posts.find_one_and_delete(q)
    if not post:
        raise HTTPException(404, "Post not found or not authorized")
    await asyncio.gather(*[
        _delete_attachment_if_unreferenced(item.get("url", ""))
        for item in post.get("attachments") or []
    ])
    return {"deleted": True}


@api.put("/community/posts/{post_id}")
async def edit_own_community_post(post_id: str, body: CommunityEditIn, user=Depends(get_current_user)):
    q = {"id": post_id}
    if user["role"] == "admin":
        enforce_manager_permission(user, "announcements.manage")
    else:
        q["author_id"] = user["id"]
    existing = await db.community_posts.find_one(q)
    if not existing:
        raise HTTPException(404, "Post not found or not authorized")
    existing_urls = {item.get("url") for item in existing.get("attachments") or [] if item.get("url")}
    attachments = await _validate_post_attachments(body.attachments, user["id"], existing_urls)
    post = await db.community_posts.find_one_and_update(
        q, {"$set": {"body": body.body, "attachments": attachments, "updated_at": iso(now_utc())}},
        return_document=ReturnDocument.AFTER,
    )
    if not post:
        raise HTTPException(404, "Post not found or not authorized")
    retained_urls = {item.get("url") for item in attachments}
    await asyncio.gather(*[
        _delete_attachment_if_unreferenced(url) for url in existing_urls - retained_urls
    ])
    return _serialize_post(post, user["id"])


app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Control-Panel-Key", "Idempotency-Key"],
)
