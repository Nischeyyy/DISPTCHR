import asyncio
import os
from datetime import datetime, timezone

from motor.motor_asyncio import AsyncIOMotorClient
from production_settings import environment_name
from worker_status import heartbeat_age, instance_id


async def local_worker_healthy(db):
    row = await db.worker_health.find_one({"_id": instance_id(), "delivery_environment": environment_name(os.environ)})
    age = heartbeat_age(row, datetime.now(timezone.utc))
    return age is not None and age <= 60


async def main() -> None:
    client = AsyncIOMotorClient(os.environ["MONGO_URL"], serverSelectionTimeoutMS=3000)
    try:
        if not await local_worker_healthy(client[os.environ["DB_NAME"]]):
            raise SystemExit(1)
    finally:
        client.close()


if __name__ == "__main__":
    asyncio.run(main())
