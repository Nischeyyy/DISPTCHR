"""Explicit deployment check. Never invoked by a public health endpoint."""
import asyncio
import secrets
import sys
import tempfile
from pathlib import Path
from uuid import uuid4

from object_storage import ObjectStorage


async def check_storage(storage: ObjectStorage) -> None:
    key = f"attachments/{uuid4()}"
    payload = secrets.token_bytes(32)
    await storage.healthcheck()
    client = storage._s3()
    await asyncio.to_thread(client.put_object, Bucket=storage.bucket, Key=key, Body=payload,
                            ContentType="application/octet-stream", ServerSideEncryption="AES256",
                            IfNoneMatch="*")
    try:
        info = await asyncio.to_thread(client.head_object, Bucket=storage.bucket, Key=key)
        if info.get("ServerSideEncryption") != "AES256":
            raise RuntimeError("Missing encryption acknowledgement")
        content, _ = await storage.get(key)
        if content != payload:
            raise RuntimeError("Unexpected content")
    finally:
        try:
            await storage.delete(key)
            if await storage.exists(key):
                raise RuntimeError("Object still visible")
        except Exception:
            print(f"Check cleanup manually for temporary object {key}", file=sys.stderr)
            raise


if __name__ == "__main__":
    try:
        with tempfile.TemporaryDirectory() as directory:
            asyncio.run(check_storage(ObjectStorage(Path(directory), production=True)))
    except Exception as error:
        sys.exit(f"Private storage check failed ({type(error).__name__}). Check S3 settings, encryption and permissions.")
    print("Private storage passed encrypted write, byte comparison and deletion.")
