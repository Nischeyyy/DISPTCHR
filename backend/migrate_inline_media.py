"""Move legacy MongoDB base64 media into the configured private object store.

Run once from a deployment shell after object storage and ClamAV are healthy:
    python migrate_inline_media.py

The migration is resumable. A MongoDB field is removed only after the matching
object has been scanned, stored, and the document update succeeds.
"""
import asyncio
import sys

import server


async def migrate_timeclock() -> tuple[int, int]:
    migrated = 0
    invalid = 0
    cursor = server.db.timeclock.find(
        {"$or": [
            {"selfie_in": {"$type": "string"}},
            {"selfie_out": {"$type": "string"}},
        ]},
        {"id": 1, "selfie_in": 1, "selfie_out": 1, "selfie_in_media": 1, "selfie_out_media": 1},
    )
    async for entry in cursor:
        entry_id = entry.get("id")
        if not entry_id:
            invalid += 1
            continue
        for legacy_field, media_field, capture in (
            ("selfie_in", "selfie_in_media", "clock-in"),
            ("selfie_out", "selfie_out_media", "clock-out"),
        ):
            encoded = entry.get(legacy_field)
            if not encoded:
                continue
            if entry.get(media_field):
                await server.db.timeclock.update_one(
                    {"id": entry_id}, {"$unset": {legacy_field: ""}},
                )
                continue
            contents = server.decode_image_base64(encoded)
            if contents is None:
                invalid += 1
                continue
            await server.malware_scanner.scan(f"legacy-{entry_id}-{capture}", contents)
            media = await server.store_private_image(f"timeclock/{entry_id}/{capture}", contents)
            try:
                result = await server.db.timeclock.update_one(
                    {"id": entry_id, legacy_field: encoded, media_field: {"$exists": False}},
                    {"$set": {media_field: media}, "$unset": {legacy_field: ""}},
                )
            except Exception:
                await server.storage.delete(media["storage_key"])
                raise
            if result.modified_count:
                migrated += 1
            else:
                await server.storage.delete(media["storage_key"])
    return migrated, invalid


async def migrate_incidents() -> tuple[int, int]:
    migrated = 0
    invalid = 0
    cursor = server.db.incidents.find(
        {"$or": [
            {"photos.0": {"$exists": True}},
            {"signature_base64": {"$type": "string"}},
        ]},
        {"id": 1, "user_id": 1, "user_name": 1, "created_at": 1, "photos": 1, "photo_media": 1,
         "signature_base64": 1, "attestation": 1},
    )
    async for incident in cursor:
        incident_id = incident.get("id")
        if not incident_id:
            continue
        stored: list[dict] = []
        try:
            if not incident.get("photo_media"):
                for index, encoded in enumerate(incident.get("photos") or []):
                    contents = server.decode_image_base64(encoded)
                    if contents is None:
                        invalid += 1
                        continue
                    await server.malware_scanner.scan(f"legacy-{incident_id}-photo-{index + 1}", contents)
                    stored.append(await server.store_private_image(f"incidents/{incident_id}", contents))
            update: dict = {}
            if not incident.get("photo_media"):
                update.update({"photo_media": stored, "photo_count": len(stored)})
            if incident.get("signature_base64") and not incident.get("attestation"):
                update["attestation"] = {
                    "source": "legacy-unverified",
                    "user_id": incident.get("user_id"),
                    "user_name": incident.get("user_name"),
                    "attested_at": incident.get("created_at"),
                }
            result = await server.db.incidents.update_one(
                {"id": incident_id},
                {"$set": update, "$unset": {"photos": "", "signature_base64": ""}},
            )
            if result.modified_count:
                migrated += len(stored)
            else:
                await asyncio.gather(
                    *(server.storage.delete(media["storage_key"]) for media in stored),
                    return_exceptions=True,
                )
        except Exception:
            await asyncio.gather(
                *(server.storage.delete(media["storage_key"]) for media in stored),
                return_exceptions=True,
            )
            raise
    return migrated, invalid


async def main() -> int:
    await server.db.command("ping")
    await server.storage.healthcheck()
    await server.malware_scanner.healthcheck()
    timeclock_migrated, timeclock_invalid = await migrate_timeclock()
    incident_migrated, incident_invalid = await migrate_incidents()
    invalid = timeclock_invalid + incident_invalid
    print(
        "Migration complete: "
        f"{timeclock_migrated} timeclock images and {incident_migrated} incident photos moved; "
        f"{invalid} invalid legacy images require manual review."
    )
    return 2 if invalid else 0


if __name__ == "__main__":
    try:
        raise SystemExit(asyncio.run(main()))
    finally:
        server.client.close()
