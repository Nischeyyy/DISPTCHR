# Production readiness report

**Assessment date** 2026-12-20
**Scope:** `Nischeyyy/DISPTCHR` workforce API, Manager Portal, guard application, and the integrated `Nischeyyy/disptchr-panel` directors' website.

## Release decision

**Production remains on hold.** The Azure trial is online. On December 20 the [paired release](https://github.com/Nischeyyy/disptchr-panel/actions/runs/50671455605) passed external HTTPS and anonymous access checks. The new client databases started empty. The first director has enrolled through the private operator flow. Do not copy earlier company data or preview accounts.

The director permission grid posts a signed batch of at most 50 reviewed accounts. In hosted environments all changes, disabled sessions and audit records commit together. A missing account, stale revision or invalid tool rejects the review. Standalone development databases accept one manager per save. The manager roster and licence searches require separate permissions. Expiry includes the full printed calendar day in Toronto. The date check does not establish registry status.

Deploy the workforce API, Manager Portal and pinned panel together. Account edits and credential resets require `expected_revision` from the displayed record. Existing accounts start at revision zero. On a conflict, load the latest record and review the differences before resubmitting. Hosted writes commit the account, session cleanup and audit event in one MongoDB transaction. The standalone local development database does not support transaction rollback.

Use `APP_ENV=staging` for the web trial. It enforces hosted authentication, storage, scanning, database transactions and worker readiness. It suppresses external email, SMS and push delivery even if credentials are supplied. Test real providers in a separate, restricted environment using production settings and approved recipients. Never promote the trial by changing the mode with pending delivery jobs.

Trial SOS alerts stay in the portal. Guards see whether a supervisor is assigned, and managers can acknowledge and resolve the alert. Announcements stay in the inbox. Password reset requests return the same trial limitation for every email address. Trial deployments skip direct email, SMS and push jobs at the source, including payroll and swap notices. Only shift reminders and community replies need background work to create inbox items.

Deploy the API and notification worker together. Readiness requires a worker heartbeat from the same environment. Before upgrading an existing installation, stop writes and check the queue for unmarked pending jobs, including future reminders and outstanding receipts. Drain or reconcile them with the current worker first. A production worker refuses jobs without a production origin. Jobs from a different environment go directly to the director's delivery review queue with message contents and tickets removed. Review the environment settings and contact the recipient through an approved channel when necessary. Never change an origin tag to force a retry.

An isolated Azure rehearsal restored synthetic databases and private objects, rejected changed bytes and revoked restored sessions. No independent client recovery point exists yet. Recheck the exact release after every deployment.

## Verified application gates

| Area | Result | Evidence |
| --- | --- | --- |
| Workforce backend syntax | Green | all production Python modules compile |
| Backend security scan | Green | Bandit reports no findings; the production Python dependency audit reports 0 known vulnerabilities |
| Backend automated tests | Green | The [workforce workflow](https://github.com/Nischeyyy/DISPTCHR/actions/workflows/ci.yml) runs the core, integration, notification and API suites separately. Verify the exact pair before promotion. |
| Packaged workforce services | Green | Encrypted private file upload and download, scanner rejection, rate limits, protected metrics and readiness recovery after independent Redis, scanner and object store outages passed in isolation. |
| Manager Portal | Green | 34 tests and production build passed, including payroll imports, amounts, guard identity, shift times, assignment controls and location display |
| Ds Panel database | Green | Schema 26 repairs double-encoded JSON fields. Five business workflows passed on PostgreSQL 17. Production verifies the database certificate and hostname. |
| Ds Panel | Green | [GitHub checks](https://github.com/Nischeyyy/disptchr-panel/actions/runs/50044612994) include PostgreSQL 17 backup and restore, migration of 19 synthetic documents to encrypted storage, repeat migration, scanner rejection, private file access, TypeScript, production build, container build and liveness. |
| Cross-application access | Green | The [paired API job](https://github.com/Nischeyyy/disptchr-panel/actions/runs/50045132276) runs the panel client against a pinned workforce backend. It verifies manager and guard creation, assigned sites, scheduling, shift retrieval and immediate access revocation. |
| Guard application | Green | Assignment, tracking, payroll, session, password recovery and retry tests, lint and TypeScript passed. Device verification remains open. |
| Native bundles | Green | CI checks the compiled iOS and Android bundles for a disposable API origin. [Native release setup](../frontend/README.md) covers the company project, provider credentials and device checks. |
| Integrated local runtime | Green | All six local entry and dependency checks passed on December 19. Recheck with `npm run verify:local` in the combined workspace. Hosted services require separate verification. |

## Completed full-stack capabilities

### Guard onboarding release checks

Deploy the workforce API and updated guard app together. Old clients that submit only a yes/no flag cannot sign. In Ds Panel Settings, a director or board member must publish the approved employment agreement, confidentiality agreement and workplace safety policy. Each deployment uses its own company identity. A change to the company name requires a new publication. Keep onboarding closed until the company approves and publishes the text.

Verify the following with test accounts in staging.

1. Start with no active version. Confirm the guard can complete other steps and cannot sign.
2. Publish three approved documents. Open them in the guard app, then replace them from a second director session. A stale signature must fail. Review the updated text and sign with the account name.
3. Confirm the guard can reopen the signed documents from Onboarding and a manager with guard access can view the matching version, signer, timestamp and fingerprint. A dashboard-only manager must not see the receipt.
4. Withdraw the version. Confirm a second guard cannot sign and the original signed copy remains accessible after a restart and a backup restore. Archive the approval and recovery evidence.

Version history resides in `agreement_versions` in the workforce database. The guard's onboarding record references the signed version and its content digest. Historical checkbox submissions remain identified as unversioned until the guard reviews and signs a published version. Replacing the text does not automatically require existing signers to sign again.

### Scheduling release checks

Managers can page through assigned shifts and open postings. The API checks scheduling permission, limits results to assigned locations and applies the search and duration range before counting matches. Open postings default to current and upcoming work. Choose Past to review ended postings. Site, project and announcement selectors retrieve all authorized pages.

Guard calendars and the clock picker read the entire requested interval. Weekly hours and estimates include every non-cancelled shift. Open postings use pages of 20 with the seven-day cutoff calculated in the device calendar. If a posting disappears while paging, return to page one. Deploy the API with both clients. Older clients only display the first batch.


Directors can retry site and assignment attachments in Manage. A matching file digest for the same site or assignment reuses its existing link after a storage integrity check. New duplicate writes are prevented by a partial unique MongoDB index. Deploy the API first and wait for index creation on all workers. Older duplicate records remain intact. Verify a repeated upload, a revision with different bytes, manager access and storage recovery in staging.

Manager payroll imports accept .xlsx and .xls files up to 10 MB. Select a single worksheet or use Main Sheet (preferred) or Sheet1. Use the master column order with a heading row, dates in Excel format or YYYY-MM-DD, and positive hours in H with up to two decimal places. Save calculated formula values before export. Each preview accepts up to 50,000 rows and 5,000 guards. Save up to 500 guards per request.

The API scans the file and stores the normalized preview for the initiating manager. It expires after 30 minutes and MongoDB removes expired previews asynchronously. The original workbook is not retained. Review each excluded row, unmatched licence, pay rate and pay period before submitting. Drafts start as regular hours with zero withholding. Review overtime and withholding before approval. A licence must match exactly one employee at approval and release.

New imports record their source file hash and worksheet rows. Duplicate detection compares licence, date, project, position and shift times (or hours if both times are absent). Compare older imports manually because prior entries lack these shift identifiers. Cancelling a draft frees its identifiers for a corrected import. Deploy the manager build and API together because the save operation now requires a server preview.

New assigned and open shifts require an explicit hourly rate. Payroll imports require the manager to supply a rate before review. These changes leave existing rates untouched. Site and project forms must use the same 25–2,000 metre radius limits as clock-in. Review older records above 2,000 metres with dispatch before launch.

The isolated scheduling database tests cover concurrent writes, waitlists, overnight projects, cancellations, inactive sites and location access. On physical devices, verify the project location, contact, directions, clock-in boundary and local day across midnight. Confirm an existing claim opens its assigned shift and only a confirmed cancellation releases it.

Release Guard web and native updates with the open shift API. Guards must explicitly request a claim, joining or leaving the waitlist, or cancellation. Cancelling requires the assigned shift ID and the revision shown to the guard. Outdated requests receive a conflict (409) so a stale waitlist button cannot cancel a new assignment. Refresh the posting before retrying. Older native builds that omit the action require an update.

Release the updated guard client with the API. In Guard Settings, turning off Shift Location Tracking stops background collection on that device. The API rejects further duty updates from all devices and omits the guard from the next live map refresh. Other signed-in devices stop their trackers on rejection. The preference leaves the active shift, attendance locations and existing historical records intact. Check this during an active shift, including after reopening Time Clock and signing in on another phone. Enable sharing again and open Time Clock to resume.

Deploy the matching Guard app and API together. Break and clock-out requests require the active `timeclock_id` and `expected_revision` from clock-in or status. Update older clients before the cutover and arrange coverage for anyone already on duty. Missing fields are rejected (422), and stale or closed entries cannot be changed (409). After a connection failure the Guard app checks status without repeating the write. Only a matching closed record confirms clock-out. If the guard cannot reconnect, contact dispatch to verify the saved record before making a manual correction. No offline payroll hours are inferred.

Release Manager Portal, the Guard client and the workforce API together. Manager shift edits require the displayed `instructions_revision` as `expected_revision` in the PUT body. Deletions require the same value in the query. After a conflict, review the latest shift before retrying. Once attendance exists, the assignment stays locked even after clock-out. Use Timeclock for corrections. The manager only sees the lock indicator through scheduling access.

On a replica set, the schedule change, Guard inbox notice and queued push commit together. Direct assignments, changes, cancellations, removal, claims, waitlist promotions and approved transfers follow this rule. The previous guard receives the former time without a link to the replacement guard’s shift. Outdated assignment links open Schedule. A reminder is separate and respects the guard's reminder preference. Provider delivery happens after commit and still requires verification on real devices.

Acknowledging a scheduled shift requires the `instructions_revision` from its detail view as `expected_revision`. Older clients without a revision receive 422 and require an update. A change to the instructions, assignment, or shift status invalidates the acknowledgement. A duplicate submission for the same version keeps the original time. Dashboard refresh limits follow the authenticated account across sessions so guards sharing a site network have separate budgets.

Location updates must include the active timeclock ID. Older clients without this field cannot send live positions. For a project shift, only managers with access to that project and the Live Locations permission can see the position. For a site-only shift, site assignment controls access. Verify native tracking stops on clock-out and logout, including when background permission is still pending.

### Director and manager sign-in

The [packaged browser exercise](https://github.com/Nischeyyy/disptchr-panel/actions/runs/50200111555) passed on an isolated HTTPS network. It checks the director login, rejection of a reused recovery code, creation of a manager through Access & Roles, Manager Portal login, and backend denial of a disabled manager's previously authenticated session. The release check must pass again on the exact pair being promoted.

The portal now keeps the signed-in profile in memory and removes profiles saved by older versions. It rechecks permissions on focus and every 15 seconds. A rejected session returns the browser to sign-in. A failed sign-out displays a retry option because the browser may still hold a valid session.

For production Ds Panel, use a separate migration job with `DATABASE_DIRECT_URL`. Run schema migration and apply the restricted runtime role before starting the web service. Only the restricted database URL belongs on the web service. The panel README describes the release checks and recurring file cleanup jobs.

### Master Timesheet recovery

Manager Portal → Timeclock searches assigned records across all pages. The Awaiting approval filter includes closed entries until a manager approves them. A corrected clock interval recomputes worked hours from the recorded breaks. A separate manual hours adjustment preserves the clock times. Require a fresh revision and an internal reason for each adjustment. Production transactions record the previous and new values, update the shift, and notify the guard of time changes. Note-only edits are private. Stored approvals remain locked. Corrections after approval belong in the Master Timesheet.

Guards can open their own records through Profile → Time history, Time Clock → History or an attendance alert. These show manager approvals, not subsequent director decisions or payroll status. Historical adjustments made before this release have no reconstructed change log. Back up and restore the timeclock_adjustments collection with the rest of the workforce database. Confirm manager authority for manual hours and the retention policy for adjustment evidence before launch.

Deploy the workforce API before enabling synchronization on the paired panel release. The signed approval feed reads the sequence counter, latest record, prior approval and next page from one database snapshot. An ahead-of-source request returns 409. Missing records within the requested window or a counter mismatch return 503. After restoring either database, check the paired backup and approval sequence before accepting more work. Never reset the counter or delete approvals to clear a sync error.

### Scheduling consistency

Production requires a MongoDB replica set or sharded cluster with transaction support. Competing requests for the same guard are serialized when managers schedule or reassign shifts, guards claim open shifts, the waitlist advances or a manager approves a swap. Clock-in marks the shift active and blocks reassignment and deletion until the time entry closes. The transaction commits before notifications are attempted. The local standalone development database only serializes scheduling in one API process and cannot roll back a partial write.

Manager forms display the browser time zone and submit UTC instants. The backend still interprets legacy timestamps without an offset as UTC. Review historical times against the original site records before launch. No automatic historical conversion has been made.

Run `DISPTCHR_SCHEDULE_TESTS=1 python -m pytest tests/test_schedule_mongo.py -q` in the backend test environment with a local mongod executable. The tests start a separate temporary replica set. On staging, check competing assignments across multiple API workers and confirm availability and permissions before cutover.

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
- Guards can request coverage from shift details, browse the marketplace, track their own offers, and withdraw before approval. Only the requester and authorized managers see the request reason. Decision notes are labelled for both guards. The marketplace excludes ended shifts and strips requester identity, notes, and assignment IDs.
- Manager decisions are bound to the reviewed offer. A withdrawal followed by another volunteer requires a fresh review. The database transaction checks the current schedule and clock, protects against duplicate transfers, and commits assignment changes and notifications together.
- Emergency SOS uses one shared API contract across the guard app and Manager Portal: alerts remain sendable when GPS is unavailable without inventing coordinates, managers can acknowledge and resolve the actual backend states, real coordinates open the correct map, and the resulting critical incident remains linked to the alert.
- The guard dashboard no longer contains a sample dispatch number. It uses the validated `DISPATCH_PHONE` production setting and disables the call action when local development has no approved company number.
- Time Clock resolves a real assigned shift even when opened directly, displays the assignment, blocks capture outside the allowed window, and is independently revalidated by the API.
- Manager Portal provides permission-controlled guards, sites, shifts, open shifts, timeclock, live locations, incidents, SOS, announcements, compliance, shift swaps, and payroll workflows.
- Manager screens expose failed reads with an accessible error and retry action instead of remaining in an indefinite loading state. Scheduling, payroll, announcements, incidents, swaps, timeclock, and compliance use permission-scoped API contracts, so a manager does not need unrelated guard-record or site-administration access to use an assigned tool.
- Manager form fields now match the authoritative API contract: sites persist coordinates, geofence radius, supervisor contacts and instructions; open shifts persist capacity and urgency; announcements persist severity and a fixed global or site-specific audience. Site-targeted announcements are enforced for list, acknowledgement, email, push, and in-app delivery.
- Open-shift slot reservation and waitlist promotion are atomic and protected by a database uniqueness invariant. Overlapping claims are rejected; duplicate cancellations fail; management cancellation/deletion releases the slot, closes active swaps, promotes the next eligible guard, and records notifications. Shift edits re-run interval and overlap validation, and timeclock edits recalculate worked hours and synchronize the associated shift.
- Payroll starts in submission or review. Managers must approve before release and release before marking paid. Return an approved entry to review before correcting figures. Only submitted entries may be deleted. Paid and cancelled entries are locked. A version check rejects stale edits and deletes.
- Calculation uses the manager’s browser time zone and includes completed shifts by clock-in day. The end date is inclusive. Managers enter a rate, a withholding percentage and overtime settings for the period. The API rounds each earning and withholding to cents, half up. Confirm these conventions with payroll before launch. This workflow records payroll and does not transfer money or perform statutory tax calculations.
- Calculated pay reserves each completed clock entry once across overlapping periods. The manager can refresh a submitted or under-review draft after corrections. Approval and release recheck the clock entries and total hours. Return an approved calculation to review before refreshing. Cancelling frees those entries. The same guard can have distinct payments in overlapping periods. Before approval, the system checks manual entries, imports and calculations against approved, released and paid work. Known shift dates narrow the comparison. Manual entries use their full period.
- If work may overlap, compare the source, dates, gross pay and hours. A payroll manager must record why the payments cover distinct work. The API checks every compared revision in the approval transaction. Older approvals without an overlap check go through review at release. The decision and compared records stay in manager history. This review cannot override an exact duplicate period, imported shift key or clock entry.
- The table highlight is optional. Turning it off does not disable the server review. Bulk operations require individual review of conflicts. Review earlier disbursements separately because completed payments remain unchanged.
- Guard pay history loads 20 periods at a time. A pay alert opens the matching period and released PDFs are downloaded through private file access.
- Guards see their own previews without internal notes and comments. Release creates a private PDF from approved amounts. Production transactions update the payroll record and enqueue notification jobs together. Test external delivery separately. Review older released entries and PDFs for any discrepancies before launch. Historical documents are not automatically regenerated.
- Durable email, SMS, and Expo notification jobs use leases, retry/backoff, retention, dead-letter state, and a separately monitored worker.
- Private uploads are owner-validated before being attached to onboarding or community records. Cross-account reuse is denied, removed post attachments are deleted only after all references are gone, deleted payroll records remove their generated stubs, and failed metadata writes clean up both local and S3 objects instead of leaving orphaned files. Timeclock selfies and incident photos are stored as private objects rather than MongoDB base64 fields; protected media routes enforce employee ownership or manager assignment, and a resumable migration moves legacy inline media without deleting it until the object write succeeds.
- Roll out the Guard client and workforce API together. A certified incident requires a guard-generated UUID in `request_id`. Edits require fresh certification. An unconfirmed submission can be retried from the same open form, including after clock-out. After leaving the form, check History before resubmitting. Draft evidence is kept in memory only.
- Deploy the Manager Portal with the API. Incident lists now return summaries and a next cursor. Open the report to load evidence and history. Reviewers must be active managers with incident permission and access to the relevant project or site. Reassign reports when access changes. Assignment does not grant access. Internal notes and reviewer changes alone do not notify guards.
- Generated incidents omit emergency text and GPS coordinates. Older generated descriptions are masked on incident reads. Restricted SOS records retain the original details. Review historical copies, backups, prior access and any delivered notifications with the privacy lead before rollout. Read masking cannot recall prior disclosures.
- Both manager review endpoints require `expected_revision` (zero for an unreviewed report). The status, timeline, guard inbox receipt and any resolution push job commit together on the production replica set. A stale reviewer must reopen the report.
- Managers can review incident photos, certification details and clock captures through authenticated image routes. The incident review history and guard-visible notes are shared across clients. Legacy internal notes are withheld from guards. Unassigned incidents and emergency alerts remain available to permitted managers. The dashboard receives only summary fields.
- Simultaneous clock-ins are constrained by a unique active-entry index. The portal sends time corrections as UTC instants and preserves untouched timestamps. A stale manager edit cannot overwrite an intervening break or clock-out. The README describes the pre-upgrade duplicate check and legacy image migration.

### Directors' Disptchr Panel

- Master Timesheet import preserves immutable source rows, provenance, row numbers, modified time, SHA-256 fingerprint, and searchable normalized records.
- Client and subcontractor invoices include editable drafts, line items, integrity validation, enforced forward-only lifecycle transitions, immutable paid/void states, audit history, and generated PDF output.
- The standalone Reconciliation Center was removed from scope. QuickBooks payment matching remains part of the accounting integration.
- Document Manager is a unified file-explorer workspace with nested folders, bulk drag-and-drop uploads, search/sort/filter controls, tags, favourites, employee association, inherited file/folder permissions, private downloads, storage quotas, attributed activity history, version restoration, copy/move operations, and a recoverable recycle bin. PDF and image files preview inline, DOCX files use a read-only escaped text preview, and XLSX files open in Spreadsheet Studio. Internal shares and token-hashed external links enforce expiry, revocation and optional download limits. Official generated/imported records remain protected from permanent deletion.
- Audit cases enforce forward-only review/resolution/closure, cannot close with open findings, and lock findings after resolution so concluded evidence cannot be rewritten.
- Record imports are content-fingerprinted per destination to prevent accidental duplicate ingestion, preserve their source artifact, report invalid rows, and leave summary-only invoice imports in an editable draft state until line integrity is established.
- Spreadsheet Studio provides a file-explorer workspace with organization sharing, recoverable deletion, FortuneSheet editing, PostgreSQL persistence, version history, and ExcelJS `.xlsx` import/export.
- TanStack grids provide sorting, search, pagination and column controls for invoice registers, the Master Timesheet and audit cases.
- Linked Excel files inherit Document Manager access. Email delivery checks attachment access again at send time. Storage migration verifies downloaded bytes before removing a source copy. A failed storage read preserves the external link download allowance.
- Report builder, complete PDF reports, audit cases, findings, evidence, activity export, letterhead generation, licensing records, and record import are database-backed and audited.
- Employment Package creates and stores six separate PDFs: employment summary/acceptance, employee information, direct-deposit authorization, emergency contact, policy/confidentiality, and licence/work eligibility.

## Notification rollout and recovery

Roll out the delivery worker before the API, then update Manager Portal and the guard app. The new worker can read old queue records. Older workers cannot render the new reference-only announcement messages. Production needs a MongoDB replica set or sharded cluster to commit the post, inbox receipts and delivery jobs together. The local standalone launcher only serializes them.

Global announcements target enabled guards at posting time. A site announcement targets guards with active or upcoming shifts there within the manager’s assigned projects, including site shifts with no project. Later staffing changes do not rewrite this audience. Confirm this audience policy before rollout. Opening an alert or clearing unread counts does not acknowledge a broadcast. The explicit acknowledgement updates both records.

Withdrawal removes message content from the app on refresh and suppresses pending deliveries when the worker rechecks the post. Already sent or in-flight messages cannot be recalled. Older unlinked receipts show a generic link to current announcements. Do not infer historical audience sizes for posts without a recipient snapshot.

### Guard password recovery

Deploy the worker and API together. The updated worker suppresses old queued
reset emails and the API rejects links generated before this release. Ask
affected guards to request a new code. Do not run an old worker against new
password reset jobs.

For the restricted live-provider check, use a designated guard mailbox. Request a reset from
the Guard app, open the message on a signed-out phone and verify the app opens
the reset form. If the email app blocks custom links, paste the code using
**Enter reset code** on the sign-in screen. The code expires 30 minutes after
the request. A new request or delivery retry supersedes the previous code.
Confirm the previous password and active sessions stop working, the new
password works and the same code fails on reuse. Verify the audit event
without copying the email, password or code into the release record.

This flow is for active guards. A director resets manager credentials and
authenticator enrollment through Ds Panel **Access & Roles**.

### SOS rollout

Deploy the API before enabling retries in the new guard app. At startup the API
adds a unique index on the guard and request ID for alerts that have a request
ID. No backfill is needed. Older apps still submit distinct requests. Deploy
the Manager Portal with the updated API.

Each new confirmation gets its own request ID. A retry on the same confirmation
uses the original message and GPS snapshot. Going back to standby starts a new
request and does not recall an alert already recorded. A guard who leaves the
screen can reopen new receipts from Alerts to check the latest status. Past
receipts without an alert ID remain readable. The snapshot stays in memory and
does not survive app termination.

Production commits the alert, incident, inbox records and outbound jobs together
on a MongoDB replica set. Acknowledgement and closure each commit the change,
guard receipt and push job together. The standalone local development database
does not provide transactional rollback. Queued jobs do not confirm delivery.
An interrupted provider response can still require operator review.

On a private test deployment use only a designated test team and isolated
delivery channels. Verify one recorded incident and one alert after retry,
manager access by assignment, status after a phone restart, and acknowledgement
and closure from the manager account. Confirm an unrelated guard cannot read the
alert. Check push receipts on signed iOS and Android builds before launch.

### Worker rollout

The API and worker containers default to production. Each worker validates the
email and SMS settings before connecting to the queue. A successful startup
does not prove delivery. Use distinct values for the access-token signing key,
director control key, metrics token and personal data encryption key.

Run one worker per container with a unique hostname. The container checks its
own heartbeat every 30 seconds and rejects one older than 60 seconds. API
readiness requires at least one current worker within 90 seconds. Start a new
worker before promoting the new API. Older heartbeats without an expiry do
not count. The database removes retired worker records after one day.
For a custom deployment set all three company fields on both services.
Leave all three unset for Skyhawk.

1. Stop old notification workers before deploying the new worker and API together. Mixing versions can resend accepted pushes or mishandle receipt jobs. Retain the new worker for pending receipts during any API rollback.
2. Existing guards must reopen the updated app and allow notifications. A valid refresh session can renew automatically. Otherwise sign in again. The worker ignores legacy push tokens. A shared phone belongs to its latest registered account. Offline sign-out clears local credentials but remote revocation requires connectivity. Push previews omit alert content.
3. Scrape the private `/internal/metrics` route with the deployment metrics token. Alert on scrape failures, worker heartbeat age over 90 seconds, rising `disptchr_notification_due_jobs`, or any `disptchr_notification_dead_jobs`. Route `disptchr_sos_unacknowledged` and `disptchr_sos_oldest_seconds` to the response team and agree escalation thresholds before launch.
4. Verify in staging that guards can see their own alert status and managers can acknowledge and close it. Exercise no GPS, no manager, loss of connectivity and revoked manager permission. A saved alert or queued message does not confirm human acknowledgement. Closed or no-longer-authorized SOS messages are suppressed on dispatch.
5. A worker saves accepted push tickets before sending another batch. Receipt polling begins after 15 minutes and does not resend. Lost responses and crashes between provider acceptance and a database write can still duplicate delivery. Review dead jobs by ID and provider records before attempting a new send. Terminal jobs remove payloads and tickets. Failed job metadata expires after 90 days, other terminal metadata after 30 days.
6. For a delivery alert, a director opens Ds Panel → Settings → Notification delivery. Compare the job ID and failure time with restricted worker logs and provider records. Check for partial acceptance and notify the affected team through an approved alternative if needed. Record the outcome once. This removes that failure from the pending alert count and preserves its failed status and original expiry. The workforce access audit retains the actor, time, decision and counters after expiry. A review never retries delivery, acknowledges an SOS or releases a restored job. Keep the item pending if evidence is inconclusive.
6. Upgrade the worker before the API begins queuing `shift_reminder` and `community_reply` jobs. On startup the API queues reminders for existing future assignments. A reminder is due one hour before the start, or immediately for a shorter lead time. At dispatch the worker checks the current guard, scheduled status, start time and settings. Replies go only to the post author and exclude self-replies. Guard Settings controls each category independently. Turning off push still allows inbox updates.
7. In staging, reassign and cancel a shift before the reminder, then test a reply with push off and with a registered phone. Confirm that the intended guard sees one inbox item and can open the correct assignment or post. Verify push receipts separately. A reminder expires at the shift start and cannot replace dispatch confirmation.

## Backup and restore drill

The panel and workforce databases are independent. A successful restore of one cannot prove recovery of the other. Coordinate the same recovery point across both and their file stores. CI uses disposable records and its own temporary storage. It does not back up company data.

**Private storage release check**
Before any data migration or traffic change, run `python check_private_storage.py` from the workforce backend and `node scripts/check-private-storage.mjs` from the panel root. Use the actual environment and service identity for each deployment. Each command conditionally creates one random 32-byte object, verifies AES256 server-side encryption and content, deletes it and checks it is no longer visible. Versioned buckets may retain prior versions according to their lifecycle policy. A forbidden response cannot confirm deletion. Investigate any failure before proceeding, including any reported temporary key. Verify anonymous access is denied in the deployed bucket policy separately.

The isolated CI exercise uses disposable TLS storage and a test signature for ClamAV. It stops the scanner, Redis and storage connectivity independently and checks workforce readiness and recovery. Production also requires current malware definitions and a separate check of the deployed services.

1. Enable managed backups and point-in-time recovery. Keep independent, encrypted copies of versioned private objects and escrow the encryption keys separately. Document the permitted loss window, target recovery time and operator responsible for restoring each service.
2. Quiesce writes and workers, including scheduled deletion work, for a coordinated baseline. Record the database snapshot IDs, timestamp and corresponding object versions in the protected backup inventory. Use isolated frozen clones. Keep outbound messaging and external integrations disabled. Prevent automatic TTL expiry during a byte-for-byte comparison.
3. Supply read-only `RECOVERY_MONGO_URL` and `RECOVERY_DB_NAME`, a separate random `RECOVERY_MANIFEST_KEY` of at least 32 characters, and the matching private S3 settings and read-only credentials through the deployment secret store. From the backend run `python verify_recovery.py record /secure/workforce.manifest`. Protect the fingerprint separately from the backups. Use the panel README procedure for PostgreSQL and its private documents.
4. Restore to new isolated targets, including independent object copies. Never use the original buckets for the restore check. Point the verifier at the restored resources and run `python verify_recovery.py verify /secure/workforce.manifest` with the original manifest key. A mismatch blocks cutover. Investigate without overwriting either copy. Verification compares user collections, records, index definitions and referenced file bytes. Legacy objects without stored checksums are compared against the baseline, which cannot establish their earlier integrity.
5. After both comparisons succeed, keep the restored services offline. Use a temporary account restricted to the restored MongoDB replica set with the same read access and delete permission on `manager_sessions`, `refresh_tokens`, `password_resets`, `push_devices` and `worker_health`, plus update permission on `notification_jobs`. Run `python verify_recovery.py invalidate-access /secure/workforce.manifest --confirm-target HOST/DATABASE`. Supply the exact host (including explicit ports or seed list) and database from the approved restore inventory. The command rechecks the fingerprint and file bytes, then clears those five collections and holds queued and in-progress notifications in one transaction. No message is automatically released. Only counts are reported. Guards and managers must sign in again, phones must register again and a new worker must report healthy. This step intentionally changes the fingerprint. Preserve the untouched backup. Never run it on the source.
6. Invalidate panel access per the panel recovery guide. If either step fails, keep traffic and workers off. Check decryption, reconcile account changes and replace any credentials, MFA recovery codes or permissions revoked since the snapshot. Complete the notification review below and check pending deletions before re-enabling workers. Check manager access, guard sign-in and scoped downloads against the restored environment. Record recovery time, recovery point, counts and failures. Retain the previous deployment until the restored services are approved.

New workforce uploads, assignment attachments and pay stubs include SHA-256 checksums. Temporary download links require an active originating session and current permissions. Links issued before this change must be requested again.

### Restored notification review

Keep workers stopped, the API offline and outbound traffic blocked. Use the same restored `RECOVERY_MONGO_URL` and `RECOVERY_DB_NAME` with read and update permission on `notification_jobs`. The review commands need no backup key or file store credentials.

1. Run `python verify_recovery.py review-notifications /secure/decisions.json --confirm-target HOST/DATABASE`. Use a fresh protected path. The report lists held job IDs, type, timing, delivery phase, previous state and attempts. It omits contacts, payloads and provider tokens. An empty list requires no action.
2. Compare each job with the authorized delivery history and current account, contact and assignment records. Review active SOS alerts immediately with the response team. A queued job may have reached a provider after the backup. Preserve the file in restricted incident records.
3. Set each `decision` to `discard` for a delivered, obsolete or invalidated message, or `resume` only when delivery is still required and the provider history supports it. Password resets can only be discarded. Use a fresh request after sign-in services return. Leave uncertain decisions unresolved and keep the service offline.
4. Run `python verify_recovery.py apply-review /secure/decisions.json --confirm-target HOST/DATABASE`. Every held job must match the current restore. Partial, changed, duplicate and stale reviews fail without releasing any jobs. The command does not contact providers. Approved work retains its schedule, attempt history and receipt phase. Discarded jobs drop payloads and tickets, retaining decision metadata for 30 days or until 30 days after a future reminder's shift. Re-export to a new file to confirm zero held jobs.
5. Record operator, recovery point, decisions and counts in the recovery log. Resume workers only after both databases and all outbound work have been reviewed. Production readiness rejects unresolved holds. Verify `disptchr_notification_held_jobs` is zero on the private collector.

## External release blockers

These items cannot truthfully be marked green from source code or a local machine:

1. **Credential rotation:** rotate every MongoDB password and signing/control secret ever pasted into a chat before using production.
2. Provision managed MongoDB, PostgreSQL, Redis, private S3-compatible storage, ClamAV, backups, point-in-time recovery, monitoring, log retention and alert escalation. Back up the panel database before applying schema 26. Verify recovery in an isolated environment.
3. **Delivery providers and dispatch line:** configure verified SendGrid, Twilio, Expo Push, and Sentry accounts, provide the real company `DISPATCH_PHONE`, and prove real email, SMS, push, call-link, and error delivery in staging.
4. Confirm first-director enrollment, sign-in, MFA and account recovery on the hosted origin. No default director exists.
5. **Business data** — Start with empty databases for this client. Enter only approved accounts, agreements, rates and sites. Keep preview and prior companies’ records out.
6. **Native ownership:** bind the Expo project, add company-owned Apple and Google signing credentials, validate on physical devices, complete privacy declarations, and submit through company store accounts.
7. **Network edge:** verify production DNS, TLS, CDN/WAF, exact HTTPS origins, independent uptime probes and the public API hostname. The public trial uses separate HTTPS origins and keeps signed control endpoints private.
8. **Operational validation:** run the automated API workflow against the deployed staging environment, plus concurrency/load tests, penetration testing, accessibility review, physical-device checks, notification delivery tests, and a documented disaster-restore exercise.
9. **Licence verification** — Ds Panel parses the Ontario public registry page. Confirm permission and reliability before relying on automated results. Use authorized manual verification for missing fields or inconclusive results.
10. **Git history privacy:** the Master Timesheet workbook and three historical upload artifacts are removed from the current tree, but remain in older Git commits. Purging them requires an approved history rewrite and force-push, followed by fresh clones for all collaborators.

## Production release sequence

1. Approve and perform the Git history rewrite, then verify the remote no longer contains the workbook.
2. Rotate exposed credentials and create separate staging and production secrets in the deployment platform.
3. Provision and verify the managed services, backups, alerting, DNS, TLS, and WAF.
4. Deploy immutable images to staging and run the API E2E workflow against that deployment plus provider, load, security, accessibility, device, and restore tests.
5. Provision the director, manager, and guard identities through the real controlled flows and confirm that the new tenant starts without imported company data.
6. Record sign-off, promote the same image digests to production, and retain the known-good rollback images.

Production must remain closed until every external blocker above has named evidence and an accountable owner. Passing source-code tests alone is not a production launch approval.
