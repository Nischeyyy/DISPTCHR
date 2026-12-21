from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from guard_schedule import local_period
from server import (
    AdminCreateOpenShiftIn,
    AdminCreateShiftIn,
    MANAGER_PERMISSION_KEYS,
    ControlProjectCreateIn,
    ControlSiteCreateIn,
    enforce_manager_permission,
    manager_assignment_filter,
    normalize_manager_permissions,
    required_manager_permission,
    valid_site_attachment_signature,
    validate_shift_interval,
)


@pytest.mark.parametrize(
    ("path", "permission"),
    [
        ("/api/admin/dashboard", "dashboard.view"),
        ("/api/sos/active", "sos.manage"),
        ("/api/sos/history/directory", "sos.manage"),
        ("/api/ops/live-locations", "locations.view"),
        ("/api/admin/guards", "guards.manage"),
        ("/api/admin/sites", "sites.manage"),
        ("/api/admin/scheduling/options", "scheduling.manage"),
        ("/api/admin/shifts", "scheduling.manage"),
        ("/api/admin/open-shifts", "scheduling.manage"),
        ("/api/admin/shift-swaps", "scheduling.manage"),
        ("/api/admin/timeclock", "timeclock.manage"),
        ("/api/admin/incidents", "incidents.manage"),
        ("/api/admin/payroll", "payroll.manage"),
        ("/api/admin/announcements", "announcements.manage"),
        ("/api/admin/community/posts/123", "announcements.manage"),
        ("/api/admin/compliance", "compliance.view"),
    ],
)
def test_manager_route_permission_map(path, permission):
    assert required_manager_permission(path) == permission


def test_shift_rates_must_be_explicit():
    fields = dict(site_id="site", start="2030-05-02T12:00Z", end="2030-05-02T18:00Z")
    for model, kwargs in ((AdminCreateShiftIn, {"user_id": "guard"}), (AdminCreateOpenShiftIn, {})):
        with pytest.raises(ValueError, match="pay_rate"):
            model(**fields, **kwargs)
        with pytest.raises(ValueError, match="pay_rate"):
            model(**fields, **kwargs, pay_rate=25.555)
        assert model(**fields, **kwargs, pay_rate=25.55).pay_rate == 25.55


@pytest.mark.parametrize("day,hours", [("2026-03-08", 23), ("2026-11-01", 25)])
def test_local_schedule_accounts_for_dst(day, hours):
    now = datetime.fromisoformat(day + "T12:00:00+00:00")
    start, end = local_period(now, "America/Toronto")
    assert end - start == timedelta(hours=hours)
    assert start.tzinfo == timezone.utc
    first, last = local_period(now, "America/Toronto", week=True, sunday=True)
    assert first == start
    assert last - first == timedelta(days=6, hours=hours)
    with pytest.raises(HTTPException) as error:
        local_period(now, "Unknown/Zone")
    assert error.value.status_code == 422


def test_missing_permissions_fail_closed():
    assert normalize_manager_permissions(None) == []
    with pytest.raises(HTTPException) as error:
        enforce_manager_permission({"role": "admin"}, "dashboard.view")
    assert error.value.status_code == 403


def test_unknown_permissions_are_removed():
    permissions = normalize_manager_permissions(["dashboard.view", "made.up", "dashboard.view"])
    assert permissions == ["dashboard.view"]
    assert set(permissions).issubset(MANAGER_PERMISSION_KEYS)


def test_employee_is_not_subject_to_manager_permission_helper():
    enforce_manager_permission({"role": "employee"}, "dashboard.view")


def test_manager_assignment_filter_includes_all_legacy_and_selected_records():
    assert manager_assignment_filter("manager-1") == {"$or": [
        {"assignment_scope": "all"},
        {"assignment_scope": {"$exists": False}},
        {"manager_ids": "manager-1"},
    ]}


def test_control_site_and_project_contracts_preserve_manager_assignments():
    site = ControlSiteCreateIn(
        name="North Campus", address="10 Main Street", latitude=43.65, longitude=-79.38,
        place_id="ChIJ-site-test", province="ON", postal_code="M5V 1A1", country="CA",
        supervisor="A. Manager", supervisor_phone="416-555-0100",
        assignment_scope="selected", manager_ids=["manager-1"],
    )
    project = ControlProjectCreateIn(
        site_id=None, name="Festival Detail", assignment_type="one_time", status="planned",
        start_date="2026-12-05", end_date="2026-12-05", address="100 Event Way",
        place_id="ChIJ-project-test", province="ON", postal_code="M5V 2B2", country="CA",
        latitude=43.7, longitude=-79.4, assignment_scope="all", manager_ids=["manager-1"],
    )
    assert site.assignment_scope == "selected"
    assert site.manager_ids == ["manager-1"]
    assert project.assignment_scope == "all"
    assert project.site_id is None
    assert project.assignment_type == "one_time"
    assert project.place_id == "ChIJ-project-test"


def test_site_attachment_signatures_reject_spoofed_files():
    assert valid_site_attachment_signature("application/pdf", b"%PDF-1.7")
    assert valid_site_attachment_signature("image/png", b"\x89PNG\r\n\x1a\nrest")
    assert valid_site_attachment_signature("image/jpeg", b"\xff\xd8\xffrest")
    assert not valid_site_attachment_signature("application/pdf", b"not a pdf")


def test_shift_interval_rejects_invalid_or_reversed_values():
    with pytest.raises(HTTPException) as invalid:
        validate_shift_interval("not-a-date", "also-not-a-date")
    assert invalid.value.status_code == 422

    with pytest.raises(HTTPException) as reversed_interval:
        validate_shift_interval("2026-11-23T12:00:00Z", "2026-11-23T11:00:00Z")
    assert reversed_interval.value.status_code == 422

    validate_shift_interval("2026-11-23T11:00:00Z", "2026-11-23T12:00:00Z")


def test_attachment_requires_site_or_schedule_permission():
    permission = required_manager_permission("/api/admin/site-attachments/file")
    assert permission == ("sites.manage", "scheduling.manage")
    for choice in permission:
        enforce_manager_permission({"role": "admin", "manager_permissions": [choice]}, permission)
    with pytest.raises(HTTPException) as denied:
        enforce_manager_permission({"role": "admin", "manager_permissions": ["dashboard.view"]}, permission)
    assert denied.value.status_code == 403
