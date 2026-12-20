"""Employee-facing assignment details and local calendar periods."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException


def parse_datetime_utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)


def local_period(now, time_zone, *, week=False, sunday=False):
    try:
        zone = ZoneInfo(time_zone)
    except (ValueError, ZoneInfoNotFoundError, OSError) as exc:
        raise HTTPException(422, "Unknown calendar time zone") from exc
    start = now.astimezone(zone).replace(hour=0, minute=0, second=0, microsecond=0)
    if week:
        start -= timedelta(days=(start.weekday() + int(sunday)) % 7)
    end = start + timedelta(days=7 if week else 1)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


async def add_guard_locations(db, shifts, *, marketplace=False):
    """Batch-load public fields. Manager assignments and internal IDs stay private."""
    common = {"_id": 0, "id": 1, "name": 1, "address": 1, "city": 1, "province": 1,
              "postal_code": 1, "country": 1, "location_name": 1}
    site_fields = dict(common)
    project_fields = {**common, "start_date": 1, "end_date": 1, "assignment_type": 1}
    if marketplace:
        site_fields["active"] = 1
        project_fields.update({"active": 1, "status": 1})
    if not marketplace:
        for fields in (site_fields, project_fields):
            fields.update({"instructions": 1, "latitude": 1, "longitude": 1, "geofence_radius_m": 1})
        site_fields.update({"supervisor": 1, "supervisor_phone": 1})
        project_fields.update({"contact_name": 1, "contact_phone": 1})
    for name, collection, fields in (("site", db.sites, site_fields), ("project", db.projects, project_fields)):
        key = name + "_id"
        ids = list({shift[key] for shift in shifts if shift.get(key)})
        locations = {}
        if ids:
            locations = {row["id"]: row async for row in collection.find({"id": {"$in": ids}}, fields)}
        for shift in shifts:
            shift[name] = locations.get(shift.get(key))
    for shift in shifts:
        for internal in ("created_by", "posted_by", "swapped_from", "last_swap_requested_at"):
            shift.pop(internal, None)


def valid_shift_rate(rate):
    return type(rate) in (int, float) and 0 <= rate <= 1000


def available_listing(shift):
    for name in ("site", "project"):
        location = shift.get(name)
        if shift.get(name + "_id") and (not location or location.get("active") is False):
            return False
    return bool(shift.get("project") or shift.get("site")) and (
        shift.get("project") or {}).get("status") not in ("completed", "cancelled")


async def announcement_audience(db, uid):
    # Older broadcasts were addressed by site. New broadcasts capture the audience at posting.
    site_ids = await db.shifts.distinct("site_id", {"user_id": uid, "status": {"$ne": "cancelled"}})
    return {"withdrawn_at": None, "$or": [
        {"recipient_ids": uid},
        {"recipient_ids": {"$exists": False}, "site_id": {"$in": [None, *site_ids]}},
    ]}
