"""Release exercise run via stdin inside the isolated CI container only."""
import os
import secrets
import ssl
import sys
import time

import boto3
import httpx
from botocore.config import Config
from pymongo import MongoClient

if (os.environ["MONGO_URL"], os.environ["DB_NAME"], os.environ["S3_ENDPOINT_URL"], os.environ["S3_BUCKET"]) != (
        "mongodb://mongo:27017", "disptchr_ci_services", "https://objects:9000", "disptchr-ci"):
    sys.exit("This exercise only runs on the disposable network")

stage = sys.argv[1]
bucket = os.environ["S3_BUCKET"]
client = httpx.Client(base_url="http://127.0.0.1:8080", timeout=15, trust_env=False)
s3 = boto3.client("s3", endpoint_url=os.environ["S3_ENDPOINT_URL"], region_name="us-east-1",
                  config=Config(retries={"max_attempts": 1}, connect_timeout=2, read_timeout=4))


def wait_for(check, description):
    last = None
    for _ in range(45):
        try:
            if check():
                return
        except Exception as exc:
            last = type(exc).__name__
        time.sleep(1)
    raise RuntimeError(f"Timed out waiting for {description} ({last})")


def alive():
    return client.get("/healthz").status_code == 200


def upload(payload):
    return client.post("/api/uploads", files={"file": ("test.pdf", b"%PDF-1.4\n" + payload + b"\n%%EOF", "application/pdf")})


if stage == "ready":
    wait_for(lambda: s3.list_buckets()["Buckets"] == [], "disposable TLS S3")
    s3.create_bucket(Bucket=bucket)
wait_for(alive, "gateway")
if stage.endswith("-down"):
    assert client.get("/readyz").status_code == 503
    assert alive()
    if stage == "redis-down":
        assert client.post("/api/auth/login", json={"email": "ci@example.com", "password": "unused"}).status_code == 503
    elif stage == "scanner-down":
        login = client.post("/api/auth/login", json={"email": "ci@example.com", "password": os.environ["CI_EMPLOYEE_PASSWORD"]})
        assert login.status_code == 200
        client.headers["Authorization"] = "Bearer " + login.json()["access_token"]
        assert upload(b"temporary outage").status_code == 503
        assert s3.list_objects_v2(Bucket=bucket)["KeyCount"] == 1
    print(stage, "blocked readiness without losing liveness")
    sys.exit(0)

wait_for(lambda: client.get("/readyz").status_code == 200, "full readiness")
dependencies = client.get("/readyz").json()["dependencies"]
for name in ("mongodb", "notification_worker", "object_storage", "redis", "malware_scanner"):
    assert dependencies[name] == "connected", name
if stage == "recovered":
    print("Readiness recovered")
    sys.exit(0)

from server import hash_password
from redis import Redis

assert client.get("/manager/").status_code == 200
assert client.get("/internal/metrics").status_code == 404
assert client.get("/internal/metrics", headers={"x-metrics-token": os.environ["METRICS_TOKEN"]}).status_code == 200
with MongoClient(os.environ["MONGO_URL"]) as mongo:
    db = mongo[os.environ["DB_NAME"]]
    credentials = {"email": "ci@example.com", "password": os.environ["CI_EMPLOYEE_PASSWORD"]}
    db.users.insert_one({"id": "test-guard", "email": credentials["email"], "full_name": "Test Guard",
                         "hashed_password": hash_password(credentials["password"]), "role": "employee", "access_status": "active"})
    token = client.post("/api/auth/login", json=credentials)
    assert token.status_code == 200
    client.headers["Authorization"] = "Bearer " + token.json()["access_token"]
    result = upload(b"synthetic private test document")
    assert result.status_code == 201, result.status_code
    path = result.json()["url"]
    assert client.get(path).content == b"%PDF-1.4\nsynthetic private test document\n%%EOF"
    key = path.removeprefix("/api/files/")
    assert s3.head_object(Bucket=bucket, Key=key)["ServerSideEncryption"] == "AES256"
    ctx = ssl.create_default_context(cafile="/ca.pem")
    with httpx.Client(verify=ctx, trust_env=False) as anonymous:
        assert anonymous.get(f"https://objects:9000/{bucket}/{key}").status_code == 403
    blocked = upload(b"DISPTCHR_SCAN_REJECT_FIXTURE")
    assert blocked.status_code == 400 and "blocked" in blocked.json()["detail"]
    assert db.stored_files.count_documents({}) == 1
    assert s3.list_objects_v2(Bucket=bucket)["KeyCount"] == 1
    registration = {"email": "unregistered@example.com", "password": secrets.token_hex(16), "full_name": "CI"}
    codes = [client.post("/api/auth/register", json=registration).status_code for _ in range(6)]
    assert codes == [403] * 5 + [429], codes
    assert Redis.from_url(os.environ["RATE_LIMIT_STORAGE_URI"]).dbsize() > 0
print("Production gateway, API, worker, TLS private files, ClamAV and shared limits passed")
