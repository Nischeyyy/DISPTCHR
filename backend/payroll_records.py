"""Shared calculations, status transitions and the employee view of payroll."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException


NEXT_STATUS = {
    "submitted": {"under_review", "approved", "cancelled"},
    "under_review": {"approved", "cancelled"},
    "approved": {"under_review", "released", "cancelled"},
    "released": {"paid"},
    "paid": set(),
    "cancelled": set(),
}
FINAL = ("released", "paid")


def money(amount):
    return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def pay_amounts(regular, overtime, rate, multiplier, tax_rate, deductions):
    if rate is None or rate <= 0:
        raise HTTPException(422, "Pay rate is required")
    base = Decimal(str(rate))
    regular_pay = money(Decimal(str(regular)) * base)
    overtime_pay = money(Decimal(str(overtime)) * base * Decimal(str(multiplier)))
    gross = regular_pay + overtime_pay
    withheld = money(gross * Decimal(str(tax_rate)))
    deducted = sum((money(Decimal(str(d["amount"]))) for d in deductions), Decimal(0))
    net = gross - withheld - deducted
    if net < 0:
        raise HTTPException(422, "Payroll deductions cannot exceed available pay")
    return {
        "regular_pay": float(regular_pay), "overtime_pay": float(overtime_pay),
        "pay_rate": rate, "hourly_rate": rate, "overtime_multiplier": multiplier,
        "gross": float(gross), "tax_rate": tax_rate, "tax_withheld": float(withheld),
        "total_deductions": float(deducted), "net": float(net),
    }


def check_transition(record, changes):
    current = record["status"]
    target = changes.get("status", current)
    if current not in NEXT_STATUS or (target != current and target not in NEXT_STATUS[current]):
        raise HTTPException(409, "This payroll status change is not allowed")
    if current in ("paid", "cancelled"):
        raise HTTPException(409, "This payroll record is closed")
    if current in ("approved", "released"):
        allowed = {"status", "comments", "paid_via"}
        if any(k not in allowed and v != record.get(k) for k, v in changes.items()):
            raise HTTPException(409, "Approved amounts are locked. Return to review before making corrections.")
    if target in ("approved", *FINAL) and str(changes.get("user_id", record["user_id"])).startswith("ext:"):
        raise HTTPException(409, "Link this entry to a guard before approval")


def revision_filter(record):
    revision = record.get("revision", 0)
    return {"id": record["id"], "status": record["status"],
            "revision": revision if revision else {"$in": [None, 0]}}


GUARD_FIELDS = {
    key: 1 for key in (
        "id", "period_start", "period_end", "pay_date", "employee_number", "status",
        "hours_regular", "hours_overtime", "hours_worked", "hourly_rate", "pay_rate",
        "overtime_multiplier", "regular_pay", "overtime_pay", "tax_rate", "tax_withheld",
        "deductions", "total_deductions", "gross", "net", "paid_via", "pay_stub_url",
        "shifts_count", "line_items.date", "line_items.hours",
    )
}
GUARD_FIELDS["_id"] = 0


def guard_period(row):
    if not row:
        return None
    if row.get("status") not in FINAL:
        row.pop("pay_stub_url", None)
    row["hourly_rate"] = row.get("pay_rate", row.get("hourly_rate"))
    row["hours_regular"] = row.get("hours_regular", row.get("hours_worked", 0))
    return row


def payroll_window(start, end, time_zone):
    try:
        zone = ZoneInfo(time_zone)
        first = datetime.combine(date.fromisoformat(start[:10]), datetime.min.time(), zone)
        after = datetime.combine(date.fromisoformat(end[:10]) + timedelta(days=1), datetime.min.time(), zone)
        return first.astimezone(timezone.utc), after.astimezone(timezone.utc), zone
    except (ValueError, OverflowError, OSError, ZoneInfoNotFoundError) as exc:
        raise HTTPException(422, "Choose valid payroll dates and time zone") from exc
