# Production readiness report

**Assessment date:** 2026-12-16
**Scope:** `Nischeyyy/DISPTCHR` workforce API, Manager Portal, guard application, and the integrated `Nischeyyy/disptchr-panel` directors' website.

## Release decision

The application code and local integrated runtime are green. Production release is **not yet authorized** because the external production environment, credentials, company accounts, real provider delivery, backup restoration, and store signing have not been supplied or exercised. Those are release blockers, not application placeholders.

No fake business records, demo accounts, default passwords, or development authentication bypasses are permitted in production. The local workforce database is intentionally empty. The locally imported Master Timesheet is held only in the ignored Panel development database; its source workbook is not part of the current Git tree.

## Verified application gates

| Area | Result | Evidence |
| --- | --- | --- |
| Workforce backend syntax | Green | all production Python modules compile |
| Backend security scan | Green | Bandit reports no findings; the production Python dependency audit reports 0 known vulnerabilities |
| Backend automated tests | Green | 67 core/security tests passed and 27 API workflows passed against a fresh disposable MongoDB database without using company data |
| Manager Portal | Green | 17 tests passed and production build passed |
| Disptchr Panel database | Green | schema v25 is required; production rejects local PostgreSQL and requires TLS; the application has no local data fallback |
| Disptchr Panel | Green | TypeScript passed; 13 test files with 38 full-stack/unit tests passed; production build passed; dependency audit reports 0 vulnerabilities |
| Guard application | Green | lint and TypeScript passed; production configuration validation passed; dependency audit reports 0 vulnerabilities |
| Native bundles | Green | production-style Expo exports completed for iOS and Android |
| Integrated local runtime | Green | API, gateway, Manager Portal, Disptchr Panel, control connection, MongoDB, and notification worker health verified |
| Unfinished-code scan | Green | no TODO, FIXME, coming-soon, not-implemented, fake-data, or placeholder-feature markers in application code; HTML input placeholder text and test mocks are legitimate |

## Completed full-stack capabilities

### Identity, access, and security

- Guard access tokens are short-lived; rotating refresh tokens are stored in native secure storage. Refresh-token replay revokes the complete token family.
- Manager sessions are HttpOnly and revocable, with mandatory TOTP MFA. Manager status and every permission are enforced by FastAPI, not only by website navigation.
- Disptchr Panel creates, enables, disables, scopes, and resets MFA for Manager accounts through a server-only control API.
- Director accounts use bcrypt-SHA256 password hashing, mandatory TOTP/recovery codes, throttling, revocable sessions, and encrypted MFA secrets.
- SIN and direct-deposit fields are encrypted at rest and masked outside authorized operations.
- Production configuration fails closed for weak or missing signing, encryption, database, cache, storage, and origin settings.

### Workforce operations

- Guard onboarding, assigned schedules, shift details and acknowledgement, open-shift claiming, shift swaps, timeclock, breaks, geofencing, location heartbeat, selfie verification, incidents, SOS, announcements, community, payroll views, credentials, notifications, and password recovery are connected to the API and database.
- Guard data screens expose API failures with an accessible error state and an explicit retry path; create, update, acknowledgement, attachment, comment, reaction, and pay-stub failures are surfaced to the user instead of being silently discarded.
- Shift swaps now cover the complete guarded lifecycle: a guard posts a specific assigned shift with an optional reason, another guard volunteers, a scheduling manager reviews the accepted request under a single-winner decision lock, the assignment transfers, both guards receive the recorded decision, and duplicate active requests are blocked by a database invariant.
- Emergency SOS uses one shared API contract across the guard app and Manager Portal: alerts remain sendable when GPS is unavailable without inventing coordinates, managers can acknowledge and resolve the actual backend states, real coordinates open the correct map, and the resulting critical incident remains linked to the alert.
- The guard dashboard no longer contains a sample dispatch number. It uses the validated `DISPATCH_PHONE` production setting and disables the call action when local development has no approved company number.
- Time Clock resolves a real assigned shift even when opened directly, displays the assignment, blocks capture outside the allowed window, and is independently revalidated by the API.
- Manager Portal provides permission-controlled guards, sites, shifts, open shifts, timeclock, live locations, incidents, SOS, announcements, compliance, shift swaps, and payroll workflows.
- Manager screens expose failed reads with an accessible error and retry action instead of remaining in an indefinite loading state. Scheduling, payroll, announcements, incidents, swaps, timeclock, and compliance use permission-scoped API contracts, so a manager does not need unrelated guard-record or site-administration access to use an assigned tool.
- Manager form fields now match the authoritative API contract: sites persist coordinates, geofence radius, supervisor contacts and instructions; open shifts persist capacity and urgency; announcements persist severity and a fixed global or site-specific audience. Site-targeted announcements are enforced for list, acknowledgement, email, push, and in-app delivery.
- Open-shift slot reservation and waitlist promotion are atomic and protected by a database uniqueness invariant. Overlapping claims are rejected; duplicate cancellations fail; management cancellation/deletion releases the slot, closes active swaps, promotes the next eligible guard, and records notifications. Shift edits re-run interval and overlap validation, and timeclock edits recalculate worked hours and synchronize the associated shift.
- Payroll hours, overtime, rates, taxes, deductions, gross and net values are recalculated by the API rather than trusted from the browser. Payroll periods have duplicate protection, imported batches are validated and rolled back on conflicts, approval comments are append-only and manager-attributed, and release/paid transitions notify the guard exactly once per state change.
- Durable email, SMS, and Expo notification jobs use leases, retry/backoff, retention, dead-letter state, and a separately monitored worker.
- Private uploads are owner-validated before being attached to onboarding or community records. Cross-account reuse is denied, removed post attachments are deleted only after all references are gone, deleted payroll records remove their generated stubs, and failed metadata writes clean up both local and S3 objects instead of leaving orphaned files. Timeclock selfies and incident photos are stored as private objects rather than MongoDB base64 fields; protected media routes enforce employee ownership or manager assignment, and a resumable migration moves legacy inline media without deleting it until the object write succeeds.
- Managers can review incident photos, certification details and clock captures through authenticated image routes. The incident review history and guard-visible notes are shared across clients. Legacy internal notes are withheld from guards. Unassigned incidents and emergency alerts remain available to permitted managers. The dashboard receives only summary fields.
- Simultaneous clock-ins are constrained by a unique active-entry index. The portal sends time corrections as UTC instants and preserves untouched timestamps. A stale manager edit cannot overwrite an intervening break or clock-out. The README describes the pre-upgrade duplicate check and legacy image migration.

### Directors' Disptchr Panel

- Master Timesheet import preserves immutable source rows, provenance, row numbers, modified time, SHA-256 fingerprint, and searchable normalized records.
- Client and subcontractor invoices include editable drafts, line items, integrity validation, enforced forward-only lifecycle transitions, immutable paid/void states, audit history, and generated PDF output.
- Reconciliation covers selected periods, trailing biweekly totals, YTD totals, client and subcontractor comparisons, duplicates, missing or extreme hours, unmatched accounts, and invoice line/total integrity.
- Document Manager is a unified file-explorer workspace with nested folders, bulk drag-and-drop uploads, search/sort/filter controls, tags, favourites, employee association, inherited file/folder permissions, private downloads, storage quotas, attributed activity history, version restoration, copy/move operations, and a recoverable recycle bin. PDF and image files preview inline, DOCX files use a read-only escaped text preview, and XLSX files open in Spreadsheet Studio. Internal shares and token-hashed external links enforce expiry, revocation and optional download limits. Official generated/imported records remain protected from permanent deletion.
- Audit cases enforce forward-only review/resolution/closure, cannot close with open findings, and lock findings after resolution so concluded evidence cannot be rewritten.
- Record imports are content-fingerprinted per destination to prevent accidental duplicate ingestion, preserve their source artifact, report invalid rows, and leave summary-only invoice imports in an editable draft state until line integrity is established.
- Spreadsheet Studio provides a file-explorer workspace with organization sharing, recoverable deletion, FortuneSheet editing, PostgreSQL persistence, version history, and ExcelJS `.xlsx` import/export.
- TanStack records grids provide consistent sorting, search, pagination and column controls for invoice registers, the Master Timesheet, audit cases/findings, and reconciliation runs/findings while server-side filtering and paging remain authoritative for large datasets.
- Report builder, complete PDF reports, audit cases, findings, evidence, activity export, letterhead generation, licensing records, and record import are database-backed and audited.
- Employment Package creates and stores six separate PDFs: employment summary/acceptance, employee information, direct-deposit authorization, emergency contact, policy/confidentiality, and licence/work eligibility.

## External release blockers

These items cannot truthfully be marked green from source code or a local machine:

1. **Credential rotation:** rotate every MongoDB password and signing/control secret ever pasted into a chat before using production.
2. **Production infrastructure:** provision managed MongoDB, PostgreSQL, Redis, private S3-compatible storage, backups, point-in-time recovery, monitoring, log retention, and alert escalation.
3. **Delivery providers and dispatch line:** configure verified SendGrid, Twilio, Expo Push, and Sentry accounts, provide the real company `DISPATCH_PHONE`, and prove real email, SMS, push, call-link, and error delivery in staging.
4. **Initial identity:** provision the first real director account and enroll its MFA. No default director exists.
5. **Business data:** approve and import real manager, guard, site, rate, invoice, and operational data. The workforce development database contains no invented records.
6. **Native ownership:** bind the Expo project, add company-owned Apple and Google signing credentials, validate on physical devices, complete privacy declarations, and submit through company store accounts.
7. **Network edge:** configure production DNS, TLS, CDN/WAF, exact HTTPS origins, uptime probes, and the public API hostname.
8. **Operational validation:** run the automated API workflow against the deployed staging environment, plus concurrency/load tests, penetration testing, accessibility review, physical-device checks, notification delivery tests, and a documented disaster-restore exercise.
9. **Licence verification:** Ontario provides a public browser verification workflow but no approved automation API has been established; licence checks therefore require an authorized human verification record unless an official integration becomes available.
10. **Git history privacy:** the Master Timesheet workbook and three historical upload artifacts are removed from the current tree, but remain in older Git commits. Purging them requires an approved history rewrite and force-push, followed by fresh clones for all collaborators.

## Production release sequence

1. Approve and perform the Git history rewrite, then verify the remote no longer contains the workbook.
2. Rotate exposed credentials and create separate staging and production secrets in the deployment platform.
3. Provision and verify the managed services, backups, alerting, DNS, TLS, and WAF.
4. Deploy immutable images to staging and run the API E2E workflow against that deployment plus provider, load, security, accessibility, device, and restore tests.
5. Provision the director, manager, and guard identities through the real controlled flows and import approved business data.
6. Record sign-off, promote the same image digests to production, and retain the known-good rollback images.

Production must remain closed until every external blocker above has named evidence and an accountable owner. Passing source-code tests alone is not a production launch approval.
