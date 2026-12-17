import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from botocore.exceptions import ClientError

from check_private_storage import check_storage
from object_storage import ObjectStorage


@pytest.mark.parametrize("failure", ["put", "encryption", "bytes", "delete", "forbidden", "visible", None])
def test_private_storage_check(tmp_path, monkeypatch, failure):
    monkeypatch.setenv("STORAGE_BACKEND", "s3")
    monkeypatch.setenv("S3_BUCKET", "ci-only")
    store = ObjectStorage(tmp_path, production=True)
    client = store._client = MagicMock()
    if failure == "put":
        client.put_object.side_effect = RuntimeError("conflict")
    client.head_object.side_effect = [
        {"ServerSideEncryption": None if failure == "encryption" else "AES256"},
        {} if failure == "visible" else ClientError(
            {"Error": {"Code": "403" if failure == "forbidden" else "404"}}, "HeadObject"),
    ]
    if failure == "delete":
        client.delete_object.side_effect = RuntimeError("denied")
    store.get = AsyncMock(side_effect=lambda key: (
        b"wrong" if failure == "bytes" else client.put_object.call_args.kwargs["Body"], None))
    if failure:
        with pytest.raises((ClientError, RuntimeError)):
            asyncio.run(check_storage(store))
    else:
        asyncio.run(check_storage(store))
    args = client.put_object.call_args.kwargs
    assert args["Key"].startswith("attachments/")
    assert args["IfNoneMatch"] == "*" and args["ServerSideEncryption"] == "AES256"
    if failure == "put":
        client.delete_object.assert_not_called()
    else:
        client.delete_object.assert_called_once_with(Bucket="ci-only", Key=args["Key"])
