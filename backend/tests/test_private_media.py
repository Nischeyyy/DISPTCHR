import asyncio
import base64
from pathlib import Path
from types import SimpleNamespace
import sys
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import migrate_inline_media as migration
import server


PNG = b"\x89PNG\r\n\x1a\n" + bytes(100)
ENCODED = base64.b64encode(PNG).decode()


@pytest.fixture
def media(monkeypatch):
    store = SimpleNamespace(put=AsyncMock(), get=AsyncMock(return_value=(PNG, None)), delete=AsyncMock())
    scanner = SimpleNamespace(scan=AsyncMock())
    monkeypatch.setattr(server, "malware_scanner", scanner)
    monkeypatch.setattr(server, "storage", store)
    return store


def records(monkeypatch, row):
    async def find(*args):
        yield {"_id": 1, "id": "entry", **row}

    collection = SimpleNamespace(find=find, update_one=AsyncMock(return_value=SimpleNamespace(modified_count=1)))
    monkeypatch.setattr(server, "db", SimpleNamespace(incidents=collection, timeclock=collection))
    return collection.update_one


@pytest.mark.parametrize("row", [
    {"photos": [ENCODED, "invalid"]},
    {"photos": [ENCODED], "photo_media": [{"id": "different"}]},
])
def test_partial_or_ambiguous_incidents_preserve_every_original(monkeypatch, media, row):
    write = records(monkeypatch, row)
    assert asyncio.run(migration.migrate_incidents()) == (0, 1)
    media.put.assert_not_awaited()
    write.assert_not_awaited()


def test_migration_checks_contents_before_removing_originals(monkeypatch, media):
    write = records(monkeypatch, {"photos": [ENCODED], "signature_base64": "signed"})
    media.get.return_value = (PNG[:-1] + b"x", "image/png")
    with pytest.raises(HTTPException, match="integrity"):
        asyncio.run(migration.migrate_incidents())
    write.assert_not_awaited()
    media.delete.assert_awaited_once()
    media.get.return_value = (PNG, None)
    assert asyncio.run(migration.migrate_incidents()) == (1, 0)
    match, changes = write.await_args.args
    assert match["photos"] == {"$eq": [ENCODED]}
    assert match["photo_media"] == {"$exists": False}
    assert changes["$set"]["attestation"]["source"] == "legacy-unverified"
    assert changes["$set"]["photo_count"] == 1


@pytest.mark.parametrize("run", [migration.migrate_timeclock, migration.migrate_incidents])
def test_unknown_write_outcome_never_deletes_a_possibly_committed_object(monkeypatch, media, run):
    write = records(monkeypatch, {"selfie_in": ENCODED, "photos": [ENCODED]})
    write.side_effect = TimeoutError
    with pytest.raises(TimeoutError):
        asyncio.run(run())
    media.get.assert_awaited_once()
    media.delete.assert_not_awaited()


def test_migration_does_not_replace_or_remove_conflicting_selfies(monkeypatch, media):
    write = records(monkeypatch, {"selfie_in": ENCODED, "selfie_in_media": {"id": "other"}})
    assert asyncio.run(migration.migrate_timeclock()) == (0, 1)
    write.assert_not_awaited()
    media.delete.assert_not_awaited()


def test_media_checks_manager_permission_and_assignment_before_storage(monkeypatch, media):
    row = {"id": "case", "site_id": "unassigned", "photo_media": [{"id": "photo"}]}
    collection = SimpleNamespace(find_one=AsyncMock(return_value=row))
    sites = SimpleNamespace(find_one=AsyncMock(return_value=None))
    monkeypatch.setattr(server, "db", SimpleNamespace(incidents=collection, timeclock=collection, sites=sites))
    manager = {"id": "mgr", "role": "admin", "manager_permissions": ["dashboard.view"]}
    with pytest.raises(HTTPException) as denied:
        asyncio.run(server.get_incident_photo("case", "photo", manager))
    assert denied.value.status_code == 403
    collection.find_one.assert_not_awaited()
    manager["manager_permissions"] = ["timeclock.manage", "incidents.manage"]
    with pytest.raises(HTTPException) as denied:
        asyncio.run(server.get_incident_photo("case", "photo", manager))
    assert denied.value.status_code == 403
    with pytest.raises(HTTPException) as denied:
        asyncio.run(server.admin_get_timeclock_selfie("entry", "clock-in", manager))
    assert denied.value.status_code == 403
    media.get.assert_not_awaited()
