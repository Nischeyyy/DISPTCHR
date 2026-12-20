"""Keyset pagination over a single authenticated audience, including timestamp ties."""
from fastapi import HTTPException


async def boundary(collection, audience, timestamp, item_id, *, inclusive=False):
    # Resolve the identifier inside the caller's scope. Never accept a timestamp
    # supplied by the client or require a cursor to still be unread.
    item = await collection.find_one({**audience, "id": item_id}, {timestamp: 1, "_id": 0})
    if not item:
        raise HTTPException(404, "This item is no longer available. Refresh to get the latest messages.")
    stamp = item.get(timestamp)
    comparison = "$lte" if inclusive else "$lt"
    same = {timestamp: stamp, "id": {comparison: item_id}}
    if stamp is None:
        return same
    return {"$or": [{timestamp: {"$lt": stamp}}, {timestamp: None}, same]}


async def page(collection, audience, timestamp, limit, before, projection, extra=None):
    filters = [audience]
    if extra:
        filters.append(extra)
    if before:
        filters.append(await boundary(collection, audience, timestamp, before))
    rows = await collection.find({"$and": filters}, projection).sort(
        [(timestamp, -1), ("id", -1)]
    ).limit(limit + 1).to_list(limit + 1)
    return rows[:limit], rows[limit - 1]["id"] if len(rows) > limit else None
