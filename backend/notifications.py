"""
Skyhawk Security Operations — Unified Notification Module
Handles email (SendGrid), SMS (Twilio), and in-app (MongoDB) notifications.
Expo push delivery is handled by the durable outbox worker in job_worker.py.

Development can omit external channels. Production configuration validation
requires email and SMS credentials before the API starts.
"""
import logging
from html import escape
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import httpx
from dotenv import load_dotenv
from company_identity import company_identity
from jobs import enqueue
from production_settings import channel_errors, environment_name

load_dotenv(Path(__file__).with_name(".env"))
COMPANY = company_identity(os.environ)
APP_ENV = environment_name(os.environ)
STAGING = APP_ENV == "staging"
if APP_ENV == "production":
    errors = channel_errors(os.environ)
    if errors:
        raise RuntimeError(", ".join(errors))

logger = logging.getLogger("skyhawk.notifications")

# ── SendGrid ──────────────────────────────────────────────────────────────────
SENDGRID_API_KEY  = os.environ.get("SENDGRID_API_KEY", "")
SENDGRID_FROM     = os.environ.get("SENDGRID_FROM_EMAIL", "")
EMAIL_ENABLED     = not STAGING and bool(SENDGRID_API_KEY and SENDGRID_FROM)

# ── Twilio ────────────────────────────────────────────────────────────────────
TWILIO_SID    = os.environ.get("TWILIO_ACCOUNT_SID", "")
TWILIO_TOKEN  = os.environ.get("TWILIO_AUTH_TOKEN", "")
TWILIO_FROM   = os.environ.get("TWILIO_FROM_NUMBER", "")
SMS_ENABLED   = not STAGING and bool(TWILIO_SID and TWILIO_TOKEN and TWILIO_FROM)

def log_status() -> None:
    """Log which notification channels are active at startup."""
    logger.info(
        "Notification channels: email=%s sms=%s",
        "enabled" if EMAIL_ENABLED else "disabled",
        "enabled" if SMS_ENABLED else "disabled",
    )


async def send_email(
    to: str,
    subject: str,
    body_html: str,
    body_text: Optional[str] = None,
    *,
    disable_tracking: bool = False,
) -> bool:
    """Send a transactional email via SendGrid. Returns True on success."""
    if not EMAIL_ENABLED:
        logger.debug("Email not configured — skipping message")
        return False
    content = [{"type": mime, "value": value} for mime, value in (
        ("text/plain", body_text), ("text/html", body_html),
    ) if value and value.strip()]
    if not content:
        return False
    payload = {
        "personalizations": [{"to": [{"email": to}]}],
        "from": {"email": SENDGRID_FROM},
        "subject": subject,
        "content": content,
    }
    if disable_tracking:
        payload["tracking_settings"] = {
            "click_tracking": {"enable": False, "enable_text": False},
            "open_tracking": {"enable": False},
        }
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                "https://api.sendgrid.com/v3/mail/send",
                headers={"Authorization": f"Bearer {SENDGRID_API_KEY}"},
                json=payload,
            )
        if response.status_code >= 300:
            logger.warning("SendGrid rejected a message with status %s", response.status_code)
            return False
        return True
    except httpx.HTTPError as exc:
        logger.warning("SendGrid delivery failed: %s", type(exc).__name__)
        return False


async def send_sms(to_phone: str, body: str) -> bool:
    """Send an SMS via Twilio. Returns True on success."""
    if not SMS_ENABLED:
        logger.debug("SMS delivery is not configured")
        return False
    if not to_phone or not to_phone.strip():
        return False
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_SID}/Messages.json",
                auth=(TWILIO_SID, TWILIO_TOKEN),
                data={"Body": body, "From": TWILIO_FROM, "To": to_phone},
            )
        if response.status_code >= 300:
            logger.warning("Twilio rejected a message with status %s", response.status_code)
            return False
        return True
    except httpx.HTTPError as exc:
        logger.warning("Twilio delivery failed: %s", type(exc).__name__)
        return False


# ── In-App Notifications ──────────────────────────────────────────────────────

async def save_inapp(
    db,
    user_ids: list,
    title: str,
    body: str,
    category: str = "general",
    link: Optional[str] = None,
    *, session=None, required: bool = False, sos_alert_id: Optional[str] = None,
    shift: Optional[dict] = None, former_start: Optional[str] = None,
    announcement_id: Optional[str] = None, timeclock_id: Optional[str] = None,
) -> None:
    """Persist in-app notification records for one or more users."""
    if not user_ids:
        return
    now = datetime.now(timezone.utc).isoformat()
    docs = [
        {
            "id": str(uuid.uuid4()),
            "user_id": uid,
            "title": title,
            "body": body,
            "category": category,
            "link": link,
            **({"timeclock_id": timeclock_id} if timeclock_id else {}),
            **({"announcement_id": announcement_id} if announcement_id else {}),
            **({"sos_alert_id": sos_alert_id} if sos_alert_id else {}),
            **({"shift_id": shift["id"], "shift_start": shift["start"],
                "shift_revision": shift.get("instructions_revision", 0)} if shift else {}),
            **({"former_start": former_start} if former_start else {}),
            "read": False,
            "created_at": now,
        }
        for uid in user_ids
    ]
    try:
        await db.notifications.insert_many(docs, **({"session": session} if session is not None else {}))
    except Exception as exc:
        if required or session is not None:
            raise
        logger.warning("In-app notification save failed: %s", type(exc).__name__)


async def swap_notice(db, swap, event, session):
    """Send private, role-specific receipts in the same transaction as the swap."""
    messages = {
        "volunteer": ("Coverage offered", "A guard offered to cover your shift. Manager approval is pending."),
        "withdraw": ("Offer withdrawn", "Your shift is open for another volunteer."),
        "cancel": ("Swap cancelled", "The requester no longer needs coverage."),
        "changed": ("Swap cancelled", "The original assignment changed. Check your schedule."),
        "reject": ("Shift swap declined", "Your swap was declined. Check your schedule for current assignments."),
    }
    title, body = messages[event]
    recipients = []
    if event != "cancel":
        recipients.append((swap["requester_id"], "mine"))
    if event in ("cancel", "changed", "reject") and swap.get("volunteer_id"):
        recipients.append((swap["volunteer_id"], "offers"))
    for uid, tab in recipients:
        await save_inapp(db, [uid], title, body, category="swap", required=True, session=session,
                         link=f"/shift-swaps/{tab}")
    if recipients:
        await enqueue(db, "push", {"recipients": [uid for uid, _ in recipients]},
                      f"swap:{swap['id']}:{swap.get('offer_id') or 'first'}:{event}", session=session)


async def shift_notice(db, shift, event, session):
    """Commit the inbox receipt and generic push job with the assignment."""
    messages = {
        "assigned": ("New shift assigned", "Review your shift details and instructions."),
        "updated": ("Shift updated", "Review the latest shift details and instructions."),
        "claimed": ("Shift claimed", "Your claim is confirmed. Review your instructions."),
        "promoted": ("Waitlist spot confirmed", "You have a shift. Review your instructions."),
        "incoming_swap": ("Shift swap approved", "You are covering this shift. Review your instructions."),
        "outgoing_swap": ("Shift swap approved", "You are no longer covering this shift."),
        "reassigned": ("Shift reassigned", "You are no longer assigned to this shift."),
        "cancelled": ("Shift cancelled", "Your manager cancelled this shift."),
        "removed": ("Shift removed", "Your manager removed this shift."),
    }
    title, body = messages[event]
    uid = shift["user_id"]
    former = event in {"outgoing_swap", "reassigned", "cancelled", "removed"}
    await save_inapp(db, [uid], title, body, category="shift", required=True, session=session,
                     shift=None if former else shift, former_start=shift["start"] if former else None)
    # Never put site details, pay, notes or the other guard's identity on a lock screen.
    await enqueue(db, "push", {"recipients": [uid]},
                  f"shift:{shift['id']}:{shift.get('instructions_revision', 0)}:{event}:{uid}", session=session)


# ── Email Templates ───────────────────────────────────────────────────────────

_BASE_STYLE = """
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: #000; color: #fff; padding: 40px 20px; max-width: 600px; margin: 0 auto;
"""

def email_template(title: str, body_lines: list, cta_text: str = "", cta_link: str = "") -> str:
    """Wrap content in a simple dark-themed Skyhawk email shell."""
    body_html = "".join(f"<p style='color:#D1D5DB;line-height:1.6;margin:8px 0'>{escape(line)}</p>" for line in body_lines)
    cta = (
        f"<a href='{escape(cta_link)}' style='display:inline-block;background:#3B82F6;color:#fff;"
        f"padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:20px'>"
        f"{escape(cta_text)}</a>"
        if cta_text and cta_link.startswith(("https://", "disptchr://")) else ""
    )
    return f"""
    <div style='{_BASE_STYLE}'>
      <div style='background:#111;border:1px solid #1F2937;border-radius:12px;padding:32px;'>
        <h1 style='color:#fff;font-size:20px;margin:0 0 8px'>{escape(COMPANY["display"])}</h1>
        <hr style='border:none;border-top:1px solid #1F2937;margin:16px 0'>
        <h2 style='color:#fff;font-size:18px;margin:0 0 16px'>{escape(title)}</h2>
        {body_html}
        {cta}
        <hr style='border:none;border-top:1px solid #1F2937;margin:24px 0 16px'>
        <p style='color:#4B5563;font-size:12px;margin:0'>
          {escape(COMPANY["name"])} · This is an automated message.
        </p>
      </div>
    </div>
    """
