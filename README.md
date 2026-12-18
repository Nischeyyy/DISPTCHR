# DISPTCHR workforce platform

This repository contains the existing Skyhawk workforce applications and their shared API. It is intentionally separate from the directors' `disptchr-panel` repository.

## Product hierarchy

1. **Ds Panel** (sibling `disptchr-panel` repository) — directors and board members control company records plus manager and employee account access.
2. **Manager Portal** (`manager-portal/`) — managers operate the guard workforce within permissions assigned by directors.
3. **Guard application** (`frontend/`) — guards use the native Expo application for shifts, timeclock, incidents, payroll, credentials, announcements, and related operations.

The FastAPI service in `backend/` is the enforcement boundary. Manager account status and permissions are checked on every protected request; disabling an account revokes its active sessions.

## Local development

From the parent workspace, run `npm run dev`. This starts the existing repositories together:

- combined workforce API and Manager Portal: `http://127.0.0.1:5050`
- directors' Ds Panel: `http://127.0.0.1:3000`

The guard product is a native iOS/Android application, not a production web application. Use Expo Go or a development build from `frontend/`.

The backend requires Python 3.11 or newer; production and CI use Python 3.12. Local secrets are generated into ignored files by `python3 scripts/setup-dev-env.py`. Public registration is disabled by default; the runtime contains no demo-data seeder.

When local MongoDB is selected, its WiredTiger data defaults to a stable folder under the operating system's temporary-data directory instead of the repository. Cloud-synced folders such as Documents, iCloud, Dropbox, and OneDrive can create conflict copies that corrupt database engine metadata. Set `DISPTCHR_LOCAL_MONGO_DIR` to an explicit non-synced path when a different persistent development location is required.

## Updating Python packages

Edit `pyproject.toml` at the repository root. With uv 0.14.0, run `uv lock` and
`bash scripts/export-dependencies.sh`. Commit the lock and both generated
requirements files together. Use the same export step on dependency update
branches. CI runs `bash scripts/export-dependencies.sh --check` and rejects drift.
The API image installs the runtime export. The test export includes the same
runtime packages and the development tools. Both verify package hashes.

## Security model

- guards use short-lived access tokens and rotating, revocable refresh tokens stored in native secure storage;
- managers use secure, HttpOnly server sessions and mandatory TOTP MFA;
- director actions arrive through a separate server-to-server control key and are enforced by this API;
- Ds Panel employee creation, enable/disable, and password reset operations write real Guard App users to MongoDB, revoke affected sessions, and append access-audit records;
- SIN and direct-deposit data are encrypted at rest and only masked values are returned to ordinary clients;
- uploaded evidence and pay stubs use private object storage in production and short-lived scoped download tokens;
- rate limits use shared Redis in production;
- notification delivery uses a durable MongoDB outbox with a separate worker, retry/backoff, leases, and dead-letter state;
- every uploaded document, image, selfie, incident photo and timesheet is type-checked and malware-scanned before persistence; production requires a private ClamAV service;
- readiness checks cover MongoDB, Redis, private object storage, ClamAV and the notification-worker heartbeat; metrics require a bearer token.

Before the first production release that contains private media storage, run
`python backend/migrate_inline_media.py` from a deployment shell. The migration scans legacy selfies and incident photos and verifies each stored object by reading it back and checking the digest. It replaces the inline data atomically only if the original fields still match. Exit code `2` indicates invalid, conflicting or concurrently modified records. Review the retained originals and rerun. After an ambiguous write timeout, verify database references before removing any orphaned objects.

The API creates a unique index on active time entries per guard. Before upgrading an existing database, check for duplicate open entries with `db.timeclock.aggregate([{ $match: { clock_out: null } }, { $group: { _id: "$user_id", count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }])`. Resolve any duplicates against the actual shift history before rollout. The index cannot be built while duplicates exist.

## Verification

Run the same gates as CI before release:

```bash
cd backend && ../.venv/bin/pytest tests -q
cd ../manager-portal && npm test -- --run && npm run build && npm audit --omit=dev
cd ../frontend && corepack yarn lint && npx tsc --noEmit && npx expo-doctor && corepack yarn audit --groups dependencies --level moderate
npx expo export --platform ios
npx expo export --platform android
```

CI also starts the real FastAPI service with a fresh disposable MongoDB database and runs the complete API workflow in `backend/tests/backend_test.py`. The workflow creates its manager, MFA enrollment, guard, site, shifts, payroll, credential, and announcement through application APIs, exercises the guard operations, and discards the database after the run.

See `docs/PRODUCTION_READINESS.md` for the release checklist, `docs/DEPLOY_OPENSHIP.md` for the scalable deployment topology, and `docs/DEPLOY_NORTHFLANK_FREE.md` for the constrained two-service free-tier layout.

## Production dependencies

Production fails closed unless real managed MongoDB, Redis, private S3-compatible storage, notification providers, strong signing/encryption keys, and HTTPS origins are configured. Apple/Google signing, EAS project binding, DNS/TLS, backups, and provider credentials are deployment-owner responsibilities; no real secret or imported employee dataset belongs in Git.

### Disposable staging verification

The manual GitHub workflow `Staging end-to-end verification` creates accounts, changes payroll and shifts, triggers an SOS, and stores test files. Use a dedicated short-lived deployment with isolated storage, queues and test notification destinations. Never point this workflow at operational infrastructure.

1. Start the staging API with a fresh database named `disptchr_e2e_<unique run ID>`, `DISPTCHR_DISPOSABLE_STAGING=1`, and a unique control key. Allow the HTTPS Manager Portal origin in `CORS_ORIGINS`. Keep the staging flag unset on live deployments.
2. In GitHub's protected `staging` environment set `DISPTCHR_E2E_BASE_URL` to the shared HTTPS origin without a trailing slash or path. Set `DISPTCHR_E2E_CONTROL_KEY` to that deployment's control key. Restrict the environment to trusted branches.
3. Run the workflow on the deployed revision. It verifies isolation through a signed request before creating test accounts with random passwords. A populated database fails this check. The remote job has no database credentials and never drops a database.
4. Retain the result, then retire that disposable deployment, including test objects, database, queues and staging credentials. Each run needs a fresh environment.
