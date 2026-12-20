"""Shared calculations, status transitions and the employee view of payroll."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from guard_schedule import parse_datetime_utc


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
        "shifts_count", "line_items.date", "line_items.hours", "company_name",
    )
}
GUARD_FIELDS["_id"] = 0


GUARD_SUMMARY = {key: GUARD_FIELDS[key] for key in (
    "_id", "id", "period_start", "period_end", "pay_date", "status", "hours_regular", "hours_overtime",
    "hours_worked", "overtime_multiplier", "gross", "net", "pay_stub_url",
)}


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


def timeclock_hours(items):
    return money(sum((Decimal(str(item["hours"])) for item in items), Decimal(0)))


async def serialize_clock(db, uid, session):
    # Share the employee write with clock-out and corrections. MongoDB retries
    # the whole snapshot on conflict, including entries added to the period.
    result = await db.users.update_one({"id": uid, "role": "employee"},
                                       {"$inc": {"schedule_revision": 1}}, session=session)
    if not result.matched_count:
        raise HTTPException(404, "Guard not found")


async def clock_source(db, row, session):
    uid = row["user_id"]
    if not row.get("time_zone") or row.get("overtime_threshold") is None:
        raise HTTPException(409, "This earlier calculation is missing its source settings. Cancel and recalculate it.")
    start, end, zone = payroll_window(row["period_start"], row["period_end"], row["time_zone"])
    await serialize_clock(db, uid, session)
    instant = {"$convert": {"input": "$clock_in", "to": "date", "onError": None, "onNull": None}}
    query = {"user_id": uid, "clock_out": {"$ne": None},
             "$expr": {"$and": [{"$gte": [instant, start]}, {"$lt": [instant, end]}]}}
    entries = db.timeclock.find(query, {"_id": 0, "id": 1, "shift_id": 1, "clock_in": 1, "hours_worked": 1},
                                session=session).sort([("clock_in", 1), ("id", 1)])
    items, ids = [], []
    async for entry in entries:
        hours = entry.get("hours_worked")
        if not entry.get("id") or type(hours) not in (int, float) or not 0 <= hours < float("inf"):
            raise HTTPException(409, "Correct incomplete timeclock hours before calculating pay")
        instant = parse_datetime_utc(entry["clock_in"])
        ids.append(entry["id"])
        items.append({"date": instant.astimezone(zone).date().isoformat(),
                      "hours": hours, "shift_id": entry.get("shift_id")})
    if not items:
        raise HTTPException(409 if row.get("line_items") else 422, "No completed timeclock entries for this period")

    # Runs made before entry IDs were stored can still be identified by shift.
    # With no shift ID, use the recorded work date for the same employee.
    shifts = [item["shift_id"] for item in items if item["shift_id"]]
    dates = list({item["date"] for item in items})
    legacy = {"clock_entry_ids": {"$exists": False}, "user_id": uid, "line_items": {"$elemMatch": {"$or": [
        {"shift_id": {"$in": shifts}}, {"shift_id": None, "date": {"$in": dates}},
    ]}}}
    if await db.payroll.find_one({"id": {"$ne": row["id"]}, "status": {"$ne": "cancelled"},
                                  "$or": [{"clock_entry_ids": {"$in": ids}}, legacy]},
                                 {"_id": 1}, session=session):
        raise HTTPException(409, "Another payroll run already includes these time entries. Check overlapping periods.")
    return {"line_items": items, "shifts_count": len(items), "clock_entry_ids": ids}


def clock_amounts(row, source):
    hours = timeclock_hours(source["line_items"])
    regular = min(hours, Decimal(str(row["overtime_threshold"])))
    overtime = hours - regular
    return {
        "hours_regular": float(regular), "hours_overtime": float(overtime),
        **pay_amounts(regular, overtime, row["pay_rate"], row["overtime_multiplier"],
                      row["tax_rate"], row.get("deductions") or []),
    }


def check_clock_source(row, source):
    def signature(items):
        return sorted((item["date"], item.get("shift_id") or "", item["hours"]) for item in items)

    ids = row.get("clock_entry_ids")
    if ((ids is not None and set(ids) != set(source["clock_entry_ids"])) or
            signature(row["line_items"]) != signature(source["line_items"])):
        raise HTTPException(409, "Timeclock hours changed. Return to review and refresh hours before approval or release.")
    check_clock_hours(row)


def check_clock_hours(row):
    if (Decimal(str(row["hours_regular"])) + Decimal(str(row.get("hours_overtime", 0))) !=
            timeclock_hours(row["line_items"])):
        raise HTTPException(409, "Regular and overtime hours must add up to the timeclock total.")


def work_dates(row):
    # Manual periods have no individual dates. In that case the entire
    # inclusive range needs checking against the other record.
    days = row.get("shift_dates") or [item.get("date") for item in (row.get("line_items") or [])]
    return {day[:10] for day in days} if days and all(days) else set()


async def review_overlaps(db, row, review, session):
    """Check previously committed work in the same snapshot as this approval."""
    start, end = row["period_start"][:10], row["period_end"][:10]
    days = work_dates(row)
    query = {
        "user_id": row["user_id"], "id": {"$ne": row["id"]},
        "status": {"$in": ["approved", "released", "paid"]},
        # Older periods can include a timestamp after the calendar day.
        "period_start": {"$lte": end + "\uffff"}, "period_end": {"$gte": start},
    }
    projection = {key: 1 for key in (
        "id", "revision", "status", "period_start", "period_end", "imported",
        "line_items.date", "shift_dates", "gross", "hours_regular", "hours_overtime", "hours_worked",
    )}
    matches = []
    async for other in db.payroll.find(query, projection, session=session):
        first = max(start, other["period_start"][:10])
        last = min(end, other["period_end"][:10])
        other_days = work_dates(other)
        common = days & other_days if days and other_days else days or other_days
        if (days or other_days) and not any(first <= day <= last for day in common):
            continue
        matches.append({
            "id": other["id"], "revision": other.get("revision", 0), "status": other["status"],
            "period_start": other["period_start"][:10], "period_end": other["period_end"][:10],
            "source": "Import" if other.get("imported") else "Timeclock" if other.get("line_items") else "Manual",
            "hours": round(other.get("hours_regular", other.get("hours_worked") or 0)
                           + (other.get("hours_overtime") or 0), 2), "gross": other.get("gross"),
        })
    if not matches and not review:
        return None
    expected = {(m["id"], m["revision"]) for m in matches}
    if not review or not review.reason.strip():
        raise HTTPException(409, "Overlapping pay periods need review. Open this entry and explain the distinct work.")
    if len(review.periods) != len(matches) or {(p.id, p.revision) for p in review.periods} != expected:
        raise HTTPException(409, "Overlapping pay periods changed. Review the updated records before approving.")
    return {"reason": review.reason.strip(), "periods": matches}
