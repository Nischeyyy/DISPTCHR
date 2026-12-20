"""Track each notification worker independently across container replicas."""
from datetime import datetime, timedelta, timezone
import os
from socket import gethostname

from production_settings import environment_name


def instance_id():
    return "notifications:" + gethostname()


def heartbeat_age(row, now):
    if not row or not isinstance(row.get("heartbeat_at"), str):
        return None
    try:
        stamp = datetime.fromisoformat(row["heartbeat_at"])
        age = (now - stamp).total_seconds()
    except (ValueError, TypeError, OverflowError):
        return None
    # Allow a small clock difference between hosts, never an indefinite lease.
    return max(0.0, age) if age >= -5 else None


async def record_heartbeat(db):
    now = datetime.now(timezone.utc)
    await db.worker_health.update_one(
        {"_id": instance_id()},
        {"$set": {"worker": "notifications", "heartbeat_at": now.isoformat(),
                  "delivery_environment": environment_name(os.environ),
                  "expires_at": now + timedelta(days=1)}},
        upsert=True,
    )
