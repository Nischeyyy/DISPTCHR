"""Shared, offline deployment checks. Never include configured values in errors."""
import re
from ipaddress import ip_address
from urllib.parse import urlsplit


def environment_name(env):
    name = env.get("APP_ENV", "development").strip().lower()
    if name not in {"development", "test", "staging", "production"}:
        raise RuntimeError("APP_ENV must be development, test, staging or production")
    return name


def channel_errors(env):
    checks = {
        "SENDGRID_API_KEY": r"SG\.\S+",
        "SENDGRID_FROM_EMAIL": r"[^@\s]+@[^@\s]+\.[^@\s]+",
        "TWILIO_ACCOUNT_SID": r"AC[a-fA-F0-9]{32}",
        "TWILIO_AUTH_TOKEN": re.compile(r"\S+"),
        "TWILIO_FROM_NUMBER": r"\+[1-9][0-9]{7,14}",
    }
    return [f"{key} is missing or invalid" for key, pattern in checks.items()
            if not re.fullmatch(pattern, env.get(key, ""))]


def valid_origin(origin):
    try:
        url = urlsplit(origin)
        host = url.hostname
        if (not host or url.scheme != "https" or url.username is not None or url.password is not None
                or origin != f"https://{url.netloc}" or url.netloc.endswith(":") or url.port == 0
                or host == "localhost" or host.endswith(".localhost") or host.endswith(".")):
            return False
        try:
            address = ip_address(host)
        except ValueError:
            labels = host.split(".")
            return (len(labels) > 1 and not labels[-1].isdigit() and len(host) <= 253
                    and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in labels))
        address = getattr(address, "ipv4_mapped", None) or address
        return not (address.is_loopback or address.is_unspecified or address.is_link_local)
    except ValueError:
        return False


def auth_errors(env):
    errors = []
    if env.get("JWT_ALGORITHM", "HS256") != "HS256":
        errors.append("JWT_ALGORITHM must be HS256 in production")
    keys = ("JWT_SECRET", "CONTROL_PANEL_API_KEY", "METRICS_TOKEN", "PII_ENCRYPTION_KEY")
    for key in keys[:3]:
        secret = env.get(key, "")
        if len(secret) < 32 or not secret.isascii() or any(c.isspace() for c in secret):
            errors.append(f"{key} must contain at least 32 ASCII characters without whitespace")
    supplied = [env[key].strip() for key in keys if env.get(key)]
    if len(set(supplied)) != len(supplied):
        errors.append("Use distinct credentials for JWT, control, metrics and PII")
    origins = [item.strip() for item in env.get("CORS_ORIGINS", "").split(",")]
    if not all(valid_origin(origin) for origin in origins):
        errors.append("CORS_ORIGINS must contain only bare production HTTPS origins")
    if env.get("SESSION_COOKIE_SECURE", "true").strip().lower() != "true":
        errors.append("SESSION_COOKIE_SECURE must be true in production")
    if env.get("ALLOW_PUBLIC_REGISTRATION", "false").strip().lower() != "false":
        errors.append("ALLOW_PUBLIC_REGISTRATION must be false in production")
    return errors
