# Northflank free-tier deployment

This is the constrained two-service layout for the current free Northflank project. It preserves the two existing repositories and their product responsibilities:

1. `disptchr-panel` runs Ds Panel as service one.
2. `DISPTCHR` runs the Manager Portal, workforce API, and durable notification worker as service two using `Dockerfile.northflank`.

The Manager Portal remains a separately built application and the worker remains a separate process. They share a container only to fit the free service limit. A larger production plan should split the API, manager site, and worker into separately scalable services using the existing Dockerfiles and `docker-compose.yml`.

## Company identity

Each client needs a separate deployment with its own databases, private storage and keys. Set the same three public values on the workforce service, Ds Panel and director provisioning job. Leave all three unset for the original Skyhawk installation.

- `DISPTCHR_COMPANY_NAME` is the full employer name on PDFs and correspondence (1–64 characters).
- `DISPTCHR_DISPLAY_NAME` is the short name for sign-in, navigation and authenticator enrolment (1–24 characters).
- `DISPTCHR_MONOGRAM` is the text inside the panel logo (1–3 uppercase letters or digits).

The guard app and Manager Portal obtain the public identity from `/api/organization`. The signed control health response must agree with Ds Panel for readiness. Verify the company name before creating documents. Existing PDFs, enrolled authenticators, app identifiers and app icons are unchanged.

## Workforce service

Use a managed MongoDB replica set or sharded cluster with transactions. The production API refuses to start against standalone MongoDB. Verify the scheduling tests and run the staging workflow before directing managers to this deployment.

- Repository: `Nischeyyy/DISPTCHR`
- Branch: `main`
- Dockerfile: `/Dockerfile.northflank`
- Build context: `/`
- Public port: `8080` over HTTP (Northflank terminates TLS)
- Liveness path: `/healthz`
- Dependency readiness path: `/readyz` (the API also exposes `/api/health`)
- Manager Portal: `/manager/`
- API: `/api/`
- Metrics: `/internal/metrics` with `x-metrics-token`

Run `python3 scripts/validate-production-env.py --env-file <exported-env-file>` before a release. The validator reports missing or unsafe settings without printing any secret value.

## Required workforce environment

All secrets belong in the deployment platform, never in Git.

| Area | Variables |
| --- | --- |
| Runtime | `APP_ENV=production`, `DB_NAME=skyhawk_ops`, `ALLOW_PUBLIC_REGISTRATION=false`, `SESSION_COOKIE_SECURE=true` |
| MongoDB | `MONGO_URL` using a restricted Atlas application user and TLS connection string |
| Auth | `JWT_SECRET`, `PII_ENCRYPTION_KEY`, `CONTROL_PANEL_API_KEY` |
| Web | `CORS_ORIGINS=https://workforce.example.com,https://panel.example.com` |
| Redis | `RATE_LIMIT_STORAGE_URI` using `rediss://` where supported |
| Private files | `STORAGE_BACKEND=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` |
| Upload scanning | `MALWARE_SCAN_MODE=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT=3310` for a private internal ClamAV service |
| Email | `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL` for a verified sender |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` |
| Company | `DISPATCH_PHONE` in E.164 format |
| Monitoring | `METRICS_TOKEN`; `SENTRY_DSN` is optional |
| Push | `EXPO_ACCESS_TOKEN` when Expo access-token security is enabled |

`CONTROL_PANEL_API_KEY` must be identical to Ds Panel's `DISPTCHR_CONTROL_API_KEY`. The other signing, encryption, provider, and metrics secrets must be distinct values.

## Ds Panel environment

Set these after the workforce service has its final HTTPS host:

```text
DISPTCHR_CONTROL_API_URL=https://workforce.example.com/api
DISPTCHR_MANAGER_PORTAL_URL=https://workforce.example.com/manager/
DISPTCHR_CONTROL_API_KEY=<same value as workforce CONTROL_PANEL_API_KEY>
```

Ds Panel production document uploads additionally require a private ClamAV endpoint:

```text
DOCUMENT_MALWARE_SCAN_MODE=clamav
CLAMAV_HOST=<private scanner host>
CLAMAV_PORT=3310
CLAMAV_TIMEOUT_MS=15000
```

The present two-service free plan has no spare service and the 512 MB application size is not sufficient for a dependable ClamAV daemon plus Ds Panel. Keep uploads fail-closed until a private scanner service is available; do not use a public multi-tenant malware-upload service for employee documents.

## Release order

1. Rotate the MongoDB password that was previously exposed and create a restricted runtime database user.
2. Create managed Redis and the private S3-compatible bucket and credentials.
3. Verify the SendGrid sender and Twilio sending number.
4. Generate independent production JWT, PII-encryption, control, metrics, and panel-encryption secrets.
5. Deploy the workforce service privately and verify `/healthz` and `/readyz`. Run `cd /app/backend && python check_private_storage.py` with the runtime identity. Follow the private storage procedure in `docs/PRODUCTION_READINESS.md`.
6. Apply the Ds Panel database migration, deploy Ds Panel, and verify `/api/live` and `/api/ready`.
7. Add the final custom domains and then set the two Ds Panel workforce URLs.
8. Link the live Skyhawk partner-login page only after both readiness checks pass.

Northflank's free sandbox is suitable for deployment testing but has no production SLA. Treat this layout as a staging path, not an Amazon/Netflix-level availability architecture.
