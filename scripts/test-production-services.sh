#!/usr/bin/env bash
# Isolated release exercise. No caller-provided database, bucket or provider credentials.
set -euo pipefail
tmp="$(mktemp -d)"
network="workforce-$(openssl rand -hex 8)"
containers=()
cleanup() {
  for id in "${containers[@]}"; do docker rm -fv "$id" >/dev/null || true; done
  docker network rm "$network" >/dev/null || true
  rm -rf "$tmp"
}
docker network create --internal "$network" >/dev/null
trap cleanup EXIT

start() {
  local service="$1"
  shift
  local id
  id=$(docker run -d --network "$network" --network-alias "$service" --name "$network-$service" "$@")
  containers+=("$id")
}

mkdir "$tmp/tls" "$tmp/scanner"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=objects \
  -addext 'subjectAltName=DNS:objects,IP:127.0.0.1' \
  -keyout "$tmp/tls/rustfs_key.pem" -out "$tmp/tls/rustfs_cert.pem" 2>/dev/null
chmod 644 "$tmp/tls/"*.pem
# This isolated database contains a single harmless test marker to exercise clamd itself.
printf 'DisptchrFixture:0:*:%s\n' "$(printf 'DISPTCHR_SCAN_REJECT_FIXTURE' | xxd -p -c 100)" > "$tmp/scanner/test.ndb"
cat > "$tmp/scanner/clamd.conf" <<'CONF'
Foreground yes
DatabaseDirectory /fixture
TCPSocket 3310
TCPAddr 0.0.0.0
MaxThreads 3
StreamMaxLength 32M
CONF
start scanner -v "$tmp/scanner:/fixture:ro" --entrypoint clamd \
  clamav/clamav:1.5.5-debian13-slim@sha256:e079692100c1c8b4d615dcecf9f198f192193cd384c66575680859823868676a \
  --config-file=/fixture/clamd.conf

export AWS_ACCESS_KEY_ID="ci$(openssl rand -hex 10)" AWS_SECRET_ACCESS_KEY="$(openssl rand -hex 20)"
start objects --tmpfs /data:uid=10001,gid=10001,mode=0700 -v "$tmp/tls:/certs:ro" \
  -e RUSTFS_TLS_PATH=/certs -e RUSTFS_ACCESS_KEY="$AWS_ACCESS_KEY_ID" -e RUSTFS_SECRET_KEY="$AWS_SECRET_ACCESS_KEY" \
  -e RUSTFS_SSE_S3_MASTER_KEY="$(openssl rand -base64 32)" \
  rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c

start mongo mongo:7 --replSet ci --bind_ip_all
for attempt in {1..40}; do
  if docker exec "$network-mongo" mongosh --quiet --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$network-mongo" mongosh --quiet --eval '
  if (!rs.initiate({_id:"ci",members:[{_id:0,host:"mongo:27017"}]}).ok) quit(1)
  for (let i = 0; i < 60 && !db.hello().isWritablePrimary; i++) sleep(500)
  if (!db.hello().isWritablePrimary) quit(1)
'
start redis redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
channels=(
  -e SENDGRID_API_KEY=SG.ci-only -e SENDGRID_FROM_EMAIL=test@example.invalid
  -e TWILIO_ACCOUNT_SID=AC11111111111111111111111111111111 -e TWILIO_AUTH_TOKEN=ci-only
  -e TWILIO_FROM_NUMBER=+14165550123
)
api_settings=(-v "$tmp/tls/rustfs_cert.pem:/ca.pem:ro" \
  -e MONGO_URL=mongodb://mongo:27017 \
  -e CI_EMPLOYEE_PASSWORD="$(openssl rand -hex 20)" -e JWT_SECRET="$(openssl rand -hex 32)" -e CONTROL_PANEL_API_KEY="$(openssl rand -hex 32)" \
  -e METRICS_TOKEN="$(openssl rand -hex 32)" -e PII_ENCRYPTION_KEY="$(openssl rand -base64 32 | tr '+/' '-_')" \
  -e SESSION_COOKIE_SECURE=true -e ALLOW_PUBLIC_REGISTRATION=false -e CORS_ORIGINS=https://manager.example.invalid \
  -e RATE_LIMIT_STORAGE_URI=redis://redis:6379/0 -e MALWARE_SCAN_MODE=clamav -e CLAMAV_HOST=scanner \
  -e STORAGE_BACKEND=s3 -e S3_REGION=us-east-1 -e S3_BUCKET=disptchr-ci -e S3_ENDPOINT_URL=https://objects:9000 \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_CA_BUNDLE=/ca.pem \
  "${channels[@]}" -e DISPATCH_PHONE=+14165550124)
start app "${api_settings[@]}" -e DB_NAME=disptchr_ci_services disptchr-northflank:ci

probe() {
  docker exec -i -u disptchr -w /app/backend "$network-app" python - "$1" < scripts/test-production-services.py
}
if ! probe ready; then
  docker ps -a --filter "name=$network" --format '{{.Names}} {{.Status}}'
  docker logs "$network-scanner" --tail 12
  docker logs "$network-app" --tail 24
  exit 1
fi
docker exec -u disptchr -w /app/backend "$network-app" python check_private_storage.py
docker stop -t 2 "$network-scanner" >/dev/null
probe scanner-down
docker start "$network-scanner" >/dev/null
probe recovered
docker stop -t 2 "$network-redis" >/dev/null
probe redis-down
docker start "$network-redis" >/dev/null
probe recovered
docker network disconnect "$network" "$network-objects" >/dev/null
probe objects-down
docker network connect --alias objects "$network" "$network-objects" >/dev/null
probe recovered

# Exercise the split deployment on its own database. The combined worker must
# never satisfy the new API's readiness check.
identity=(-e "DISPTCHR_COMPANY_NAME=North & West" -e DISPTCHR_DISPLAY_NAME=North -e DISPTCHR_MONOGRAM=NW)
start api "${api_settings[@]}" "${identity[@]}" -e DB_NAME=disptchr_ci_split disptchr-api:ci
start edge disptchr-edge:ci
check_split() {
  docker exec -i -u disptchr -w /app/backend "$network-app" python - "$1" <<'PY'
import sys
import time
import httpx

with httpx.Client(base_url="http://edge", trust_env=False, timeout=8) as client:
    for _ in range(45):
        try:
            live = client.get("/healthz")
            if live.status_code == 200 and live.json() == {"status": "ok"}:
                ready = client.get("/readyz")
                if sys.argv[1] == "without-worker" and ready.status_code == 503:
                    break
                if ready.status_code == 200 and sys.argv[1] == "with-worker":
                    assert ready.json()["dependencies"]["notification_worker"] == "connected"
                    break
        except httpx.HTTPError:
            pass
        time.sleep(1)
    else:
        raise RuntimeError("Split deployment did not reach expected readiness state")
    assert client.get("/api/organization").json() == {"name": "North & West", "display": "North", "monogram": "NW"}
    assert client.get("/internal/metrics").status_code == 404
PY
}
check_split without-worker
start worker -e MONGO_URL=mongodb://mongo:27017 -e DB_NAME=disptchr_ci_split \
  "${channels[@]}" "${identity[@]}" disptchr-api:ci python job_worker.py
check_split with-worker
docker exec "$network-worker" python worker_healthcheck.py
echo "Split service liveness, worker readiness, identity and private metrics passed."
