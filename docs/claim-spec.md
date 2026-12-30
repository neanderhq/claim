# Claim specification

## Authority, scope and delivery boundaries

Claim is an expense reports and approvals workspace for a company of up to 200 people. This specification preserves the agreed scope recorded in the previous scope summary and applies the latest explicit user requirements wherever they supersede it. In particular, OCR runs inside the app with Tesseract.js, receipts are stored in PostgreSQL, and no paid OCR service is required. The external scope was recovered in the preceding session; it was not reread during this documentation action. This document describes required behavior, not a claim that it is implemented.

Use **Claim** throughout the UI, emails and exports. Browser page titles use `Page name · Claim`. Keep the repository private pending owner acceptance and explicit release authorization. Never deploy, publish, message people, merge, modify main, or bypass review as part of this work. Work on `feature/claim-expense-approvals`. This documentation action makes no commit or push; the outer workflow handles the exact Step 1 commit.

| Delivery | Required result |
| --- | --- |
| Step 1 — specification | This implementation-ready specification: data, permissions, revision lifecycle, money, duplicate rules, exports, OCR, jobs and security. |
| Step 2 — foundation | PostgreSQL with Drizzle and committed migrations installing from empty; Better Auth email/password, email reset, sessions/revocation, revoke other sessions on password change, sole-admin protection, rate limits and same-origin checks; company setup by the verified Neander publisher; four roles, teams/managers, categories, cost centers, receipt thresholds, currency and invitations. |
| Step 3 — claims | Reports and full line fields, exact money and frozen manual FX, image/PDF receipt originals in PostgreSQL with SHA-256 and 10 MB limit, in-app Tesseract.js OCR, editable uncertainty/failure, review exceptions and reasoned overrides. |
| Step 4 — permissions and UI | Server-side authorization on every protected route, own-report and team scopes, finance company scope, complete second-company isolation integration tests, clean responsive working UI. |
| Later agreed features | Full manager/finance approval queues and history, immutable CSV/PDF export packets and batches, comments, search/pagination at scale, notifications/reminders, CSV imports, archive/restore, durable background jobs, backup/recovery and 200-person acceptance. Preserve their contracts below; do not silently claim them delivered by steps 1–4. Foundational job/email support needed for reset, invitations and OCR belongs in the current steps. |

Later features are still agreed product scope, not exclusions. The report/revision and export design must support them without changing the meaning of already approved data. Outside scope: money movement or reimbursement execution; banking, cards and feeds; travel booking; invoicing/bill pay; automatic/live FX; tax/accounting compliance engines; HRIS/accounting sync; legal e-signatures; analytics/BI.

## Architecture and persistence contract

Retain the pinned Node/pnpm runtime, Next.js App Router, React/TypeScript and existing setup/build entry points. Required additions are PostgreSQL, Drizzle schema and committed ordered migrations, Better Auth and Tesseract.js. These technologies are user-directed, not alternative proposals. No paid services may be silently added. Any email transport, sender/domain/DNS, hosting capacity or runtime dependency must be explicitly configured and its operational limits disclosed. Receipt storage needs no external object-storage account.

Drizzle schema, database constraints and repository queries must agree. Migrations have an ordered history; do not mutate an applied migration to conceal schema changes. Fresh-install acceptance uses an explicitly isolated disposable test database, drops and recreates that database only, applies all committed migrations and exercises real integration tests without skips. Preserve existing migration history or document an explicit upgrade path for an existing installation. Never use production or personal data for this proof.

Database access is lazy and runtime-only. Importing modules, collecting page data and building the standalone production image must work without a database URL or reachable database. Authenticated pages fetch at request time; build output must not contain company data. A configured but unavailable database returns a useful service-unavailable state, never demo data. Any optional preview must be clearly labeled read-only and must not report a save that did not happen.

## Logical data model

Use opaque UUID identifiers for business records, UTC timestamps and explicit company ownership. Better Auth may use its supported identifier format for identity tables; membership references must match it. All company-owned parent/child relationships require company-consistent foreign keys or an equivalent enforced relational constraint, not just an application convention. Company-scoped unique indexes, revision/version checks, transaction boundaries and actor audit fields are required.

| Entity | Required fields and invariants |
| --- | --- |
| Auth identity/account/session/verification | Better Auth-managed identity, password hash, expiring sessions and one-time verification/reset tokens. Never store plaintext passwords or reusable reset tokens. A global identity grants no company access without active membership. |
| Company | ID, name, ISO base currency, policy version, created time. Changing base currency must not reinterpret historical lines or exports; establish a new policy version for future reports. |
| Membership | Company, identity, display name, role (`admin`, `finance`, `manager`, `employee`), active flag and version. Unique identity per company. At least one active admin always remains. |
| Team and team membership | Company, team name, active manager assignments and member assignments. Managers must be active members of that same company. Effective assignment/version changes are audited; historical reviews retain the assigned reviewer snapshot. |
| Category and cost center | Company, stable ID, name/code, active flag. Deactivation preserves historical labels and references. |
| Receipt policy | Company, version, currency-aware receipt thresholds and applicable category rules. Snapshot the applicable version on submission. Threshold comparisons use company minor units; equality at the configured threshold requires a receipt. |
| Invitation | Company, normalized email, intended role/team, inviting admin, hashed one-time token, expiry, accepted/revoked timestamps. Acceptance must match the invited verified identity; retries cannot create duplicate memberships. |
| Report | Company, owner membership, title/reference, current draft/version, current submitted revision, state, assigned reviewers, created/updated timestamps and optimistic-lock version. Ownership cannot be supplied to bypass authorization. |
| Draft line | Report/company, stable line ID, merchant, expense date, category, business purpose, billable boolean, cost center, notes, original currency/minor amount, company currency/minor amount, manual FX rate/date and calculation metadata. Required fields can be incomplete while drafting but must create visible exceptions. |
| Report revision and revision line | Append-only numbered snapshot of report, all lines, attachments, policy and reviewer assignments, totals, exception decisions and content hash at submission. Unique `(company, report, revision number)`. Prior snapshots never change when drafts/policies/OCR change. |
| Receipt | Company/report/line linkage, original filename, validated media type, byte length, original `bytea`, SHA-256 of original bytes, uploader and upload time. Revision attachment links preserve the exact receipt used. A receipt cannot reference another company's line. |
| OCR run and field result | Company, receipt, input hash, engine/language/version, run status, attempts/errors, extracted merchant/date/amount/currency, per-field confidence, raw candidate and user-confirmed value/provenance. A new run never overwrites a user's correction or approved snapshot. |
| Exception and override | Company, report/line/revision, type, source evidence, policy version, review status, reviewer, nonempty reason and decision time. Keep previous decisions; changed evidence requires reevaluation. |
| Approval event | Company/report/revision, actor, role snapshot, from/to state, decision/reason, timestamp and unique operation key. Append-only and linked to exactly the reviewed revision. |
| Comment | Company/report/revision, author, text, timestamps and visibility scope. Preserve edit/removal audit records. Never expose another company's thread. |
| Export batch and batch item | Company, creator, immutable selection of approved report/revision IDs, format/schema version, generated bytes or reproducible frozen payload, content digest, totals/currencies, history and generated time. Item IDs reference immutable revisions, not mutable report heads. |
| Job/outbox record | Company where applicable, job kind, minimal payload reference, deduplication key, status, attempt count, next attempt, lease/heartbeat, last safe error and completion time. Persist before acknowledging work. |
| Audit event/import run | Company, actor, operation and target, safe change metadata/time; imports additionally record source digest, row results, idempotency key and resumable status. Do not put secrets or receipt bytes in audit logs. |

Reports contain multiple lines and multiple receipts where needed. Totals are derived from stored line minor units, never separately editable floating-point fields. Tenant keys must propagate to attachment downloads, jobs, searches, counts, comments, exports and audit queries. Index company/status/owner/team/date, normalized duplicate evidence and runnable jobs; paginate rather than loading the entire company dataset.

## Company setup, identity and permissions

Company bootstrap requires a verified account matching the original Neander publisher. The server loads the publisher email through the managed auth integration, rate limits the request and creates the first company and administrator atomically. Existing companies and roles keep their current permissions. New colleagues use invitations.

Better Auth owns email/password authentication, hashing, secure session cookies and expiring one-time password reset by email. Reset responses must not reveal whether an address exists. Reset links use a configured trusted application origin, not an untrusted request host. List a user's sessions and allow individual/current-session revocation. Password changes revoke all other sessions; password reset revokes existing sessions. Expired/revoked sessions immediately lose protected access. Disabled membership loses company access even if the identity session remains valid elsewhere.

Admin membership updates, removal, deactivation and role changes lock/check company admin membership in one transaction, so two simultaneous changes cannot remove the last active admin. Admin invitations and assignment changes are audited. Invitations expire, can be revoked and are consumed once. Tokens are not sufficient to choose a different company/role/email during acceptance.

| Role | Company-scoped authority |
| --- | --- |
| Employee | Create/edit own drafts, upload/read own receipts, submit/resubmit own reports, view own history and comments. No access to peers, company configuration or exports. |
| Manager | Employee capabilities for own reports; view and review reports assigned through their managed teams. No unrelated team/company access. |
| Finance | View all reports/receipts within the active company, review finance queue and approved revisions, reasoned policy/duplicate overrides and exports. No cross-company access. |
| Admin | Manage company settings and logo, memberships, teams/policies and invitations; company-wide oversight and finance export capability. Can pass a waiting review on to another eligible person. Administration never bypasses the immutable-revision rules. |

Derive identity, active company membership, role and assignments from the validated session and server records. Never trust `x-claim-role`, client company IDs, owner IDs, UI switches or caller-supplied export rows as authority. Resolve each requested object within the authorized company and actor scope before reading or writing; return consistent not-found/forbidden responses without leaking existence. Apply this to pages, route handlers, server actions, downloads, OCR status, export status and worker payload resolution. Only health and the deliberately public auth/setup entry points are unauthenticated, with their own input/rate protections.

A person belonging to two companies must explicitly select an authorized active company; selection cannot cross-link data. Managers are scoped to assigned team reports, employees to their own, finance/admin to their company. Recheck assignment and membership at mutation time.

The home page counts the reports a person may open, by status, with their amounts. Every currency keeps its own sum, and each number opens the matching list. A company logo is a square picture made from the chosen file, without the file's hidden details. It is part of the company's signed backup, and shows on the public sign-in page only while the installation has one company.

Reviewers follow one order, so every waiting report has somebody who can act on it. The manager step goes to the owner's team manager, then an administrator, then another manager, then finance. The finance step goes to finance, then an administrator, then a manager; the first approver decides it only when nobody else can. An owner decides on their own report only while they are the company's one active reviewer. That decision is marked "approved by the owner" in the history, the CSV and the PDF. Nothing is approved automatically.

A draft that was never sent, or was withdrawn, is private to its owner, including direct links and receipts. When a draft needs a review reason, its owner asks for it: one reviewer gets an email and the draft joins the reviewers' waiting list until no reason is needed. A draft that was never sent can be deleted with everything in it.

## Reports, revisions and state machine

Drafts allow incremental saves and visibly incomplete lines. Each mutation checks an expected version and returns conflict on stale edits. Submission validates fields, money, policy and exceptions, then transactionally creates a new immutable numbered revision, records the event and queues follow-up work. Retry with the same operation key returns the original result, not a second revision. A revision is content data plus its review history; do not overwrite it to represent later corrections.

| From | Action/actor | To and invariant |
| --- | --- | --- |
| Draft | Owner submits | Submitted; snapshot current lines, receipts, FX, exceptions and policy. |
| Submitted | Server routes to assigned eligible manager | Manager review; missing assignment is visible and blocks progress. |
| Manager review | Assigned manager accepts | Finance review; decision identifies exact revision. |
| Submitted, manager review, finance review | Authorized reviewer requests changes with reason | Changes requested; retain revision and decisions. |
| Changes requested | Owner edits | Draft working copy; original submitted revision stays intact. |
| Draft after changes | Owner resubmits | Submitted with next revision number; old approvals do not carry over. |
| Finance review | Authorized non-owner finance reviewer approves | Approved; mandatory exceptions resolved/overridden with reasons. |
| Approved | Finance/admin generates successful batch | Exported; batch references exact approved revision. Failed generation must not mark exported. |
| Approved or exported | Authorized company archive action | Archived; retain prior state and all evidence. |
| Archived | Authorized restore action | Restore the recorded prior approved/exported state, never invent approval or export history. |

No direct draft-to-approved transition. No approval against a different current revision, self-approval, duplicate decision replay or approval after an intervening changes request. Commit state, event and outbox work atomically. Use conditional version/state updates and transactions so concurrent decisions cannot both win. Approved/exported revisions cannot be edited; corrections require a new working revision and renewed review. Archive is not deletion. Full approval screens, archive/restore and export workflow are later features; these invariants must guide the current schema and security boundaries.

## Money and foreign exchange

Use ISO 4217 alphabetic codes and the applicable minor-unit exponent: EUR/USD use 2, JPY 0, KWD 3. Validate against a maintained supported currency/exponent table; never assume all currencies have two decimals. Persist the currency/exponent snapshot used for a line. Parse decimal strings directly into integer arithmetic; transmit large minor integers as decimal strings and store PostgreSQL `bigint` (or reject out-of-range values explicitly). Never use JavaScript `Number` for financial calculation, aggregation or serialization.

Original amount entry must match the currency's permitted fractional digits; reject ambiguous separators and excessive amount precision rather than silently changing what was entered. Amounts represent expenses; any later credit/refund support must explicitly define signs and approvals before accepting negative lines. Zero and invalid amounts are required-field exceptions and cannot silently pass review.

For foreign expenses require a manually entered positive decimal rate and rate date. Rate direction is **company major units per one original major unit**. No live lookup or automatic rate replacement. Accept at most 8 decimal places for the rate and store its exact decimal coefficient/scale. Freeze original minor units, both ISO codes/exponents, rate string, rate date, rounding mode and resulting company minor units on the line and submitted revision.

Calculate `companyMinor = roundHalfUp(originalMinor × rate × 10^companyExponent / 10^originalExponent)` with exact integer/rational arithmetic. Round once at the final company minor unit; half-up means nearest, with exact halves away from zero. Sum already rounded line company amounts to obtain report totals. For a same-currency line rate is exactly 1, no manual rate date is needed, and amounts agree. A company currency/policy change never recalculates old lines. Optional quantity/unit-price detail must not introduce intermediate rounding or replace the authoritative expense total.

Acceptance examples: EUR `10.00` stores `1000`; JPY `100` stores `100`; KWD `1.234` stores `1234`. USD `10.00` to EUR at `0.845` freezes EUR `845` minor units. USD `1.00` to EUR at `0.845` rounds to `85`. JPY `100` to EUR at `0.006` becomes `60` EUR minor units. Editing a later exchange rate cannot alter an approved line or batch. Currency formatting must use the correct exponent, never convert stored integers through floating point.

## Receipts and OCR

Accept supported raster images (initially JPEG, PNG and WebP) and PDFs, with clear camera/file picker support on phones. Display supported formats; reject unsupported camera formats with actionable guidance instead of storing undecodable content. Maximum is **10 MB per file**, defined for implementation as 10,000,000 bytes; enforce during streaming and again before persistence. Validate extension, declared media type and file signature/decodability; do not trust filenames. Reject malformed, oversized or password-protected/unprocessable input with a clear state. Bound decoded pixels, PDF pages, processing time and memory to prevent resource exhaustion.

Persist exact original bytes in PostgreSQL `bytea`, length and SHA-256 calculated server-side from those bytes. Render previews from safe decoded derivatives; serve originals only through scoped authenticated handlers with safe filenames, content headers and download disposition where needed. A thumbnail is not a replacement for the original. No public bucket/link is required. Replacement creates a new receipt record and retains historical revision links. Hashing does not authorize receipt access or delete duplicate uploads.

While a report is a draft, its owner can delete a receipt from an expense. The file and its reading job are removed, unless a sent revision holds the file or a value was taken from it; then the file is kept with a removed line, outside lists, totals and duplicate checks. Each deletion is recorded with its owner, file name and time.

Run Tesseract.js within the application worker runtime, without a paid OCR provider or sending receipt bytes to an external OCR endpoint. Bundle/pin engine, worker and language assets for repeatable operation. Rasterize PDF pages locally before OCR using a bounded runtime dependency; declare that dependency in the deployment recipe when implemented. OCR must survive process restarts through durable job records, not an untracked request promise.

Extract merchant, expense date, amount and ISO currency as separate candidate fields. Store each field's confidence in 0–100, source text/page and extraction method. A document-level confidence is not a substitute. Proposed initial rule: candidates below 80, ambiguous dates/currencies, missing values or invalid values require explicit confirmation; even high-confidence values remain editable. Merchant/currency inference must be identified as inferred. Receipt text may be imperfect; validation still applies to user-confirmed values.

Expose queued, running, succeeded, needs confirmation and failed states, attempt details safe for users and retry/manual-entry controls. Failed OCR never discards bytes or prevents manual completion. Do not overwrite user edits when delayed OCR finishes; present candidates for acceptance. Save confirmed values separately from original extraction, with actor/time. OCR never submits, approves, changes frozen FX or silently resolves an exception.

## Exceptions and duplicate detection

Evaluate missing receipts, missing/invalid required fields, receipt thresholds, missing FX/date and likely duplicates. Drafts remain saveable with flags. At submission/review show every unresolved exception and its evidence; missing structurally necessary money/currency data blocks submission because a coherent revision cannot be calculated. Policy exceptions may proceed only through visible review, never implicit acceptance.

Duplicate matching is company-scoped and uses **either** independent rule:

1. Equal SHA-256 of original receipt bytes, regardless of merchant/date/amount extraction differences.
2. Equal normalized merchant, expense date and original amount minor units **plus original currency**, even when receipts are absent or their hashes differ.

Normalize merchant deterministically (Unicode normalization, trimmed/collapsed whitespace, case folding); do not use fuzzy matches as proof. Expense date is a calendar date, not upload timestamp. Compare exact minor units and currency, not formatted strings or converted amounts. Exclude a line's own current identity when reevaluating it; preserve links to other reports and relevant historical evidence. A hash match with changed OCR values must still flag; a merchant/date/amount match with different bytes must also flag. Different companies must neither match nor reveal each other's existence.

Flag likely duplicates for human review. Never automatically delete, merge, approve or reimburse. Authorized reviewer may override a policy/duplicate exception only with a nonempty reason, actor, time and evidence/revision link. Owners cannot override their own review. Missing receipt exceptions need an explanation and authorized decision. An override cannot manufacture required money fields or bypass company boundaries. Changes to material line/receipt evidence invalidate prior applicable decisions and rerun checks. Show resolved as well as open exceptions in history.

## Immutable exports and later workflows

Finance/admin selects approved company revisions on the server; client-supplied row content is never the source of financial truth. In one transaction reserve a unique batch operation and freeze selected revision IDs, line/receipt/history data, format/schema version and totals. Generate CSV and PDF packets from that snapshot. Persist output digest and immutable batch record; repeated downloads return the same bytes/version. Retries return the same batch for the same operation key. A new export is a distinct auditable batch, never an overwrite or silent duplicate.

CSV rows include Claim branding/context, batch/report/revision/line identifiers, employee, expense fields, original amount/currency, rate/date, frozen company amount/currency, exceptions/override reasons and approval history references. Escape formulas, delimiters and newlines. Reserved identifiers cannot be replaced by arbitrary row keys. PDF packets contain the report, receipts and approval/exception history with the same identifiers. Both enforce company/role scope, including generated-file retrieval. Exports do not initiate payments.

Later comments, queues, filters, search and pagination use the same permission predicates for rows and counts. CSV imports validate each row, preserve row errors and support idempotent retries without bypassing normal money, duplicate, policy or submission rules. Archive/restore preserves audit and exports. Backup/recovery must cover database records and exact receipt bytes; acceptance includes restore into an isolated database and original-byte hash comparison. A 200-person test dataset is synthetic and company-isolated.

## Durable jobs and email

Use a PostgreSQL-backed queue/outbox with transactional enqueue, unique operation keys, available-at timestamps, bounded attempts with backoff, leases/heartbeats, safe errors and a failed/dead-letter state. Workers claim jobs atomically and recover abandoned leases after restart. Every handler revalidates company/object references; payloads cannot be used to cross companies. Completion and externally observable effects must be idempotent where supported. Persist email delivery identifiers; if a transport outcome is uncertain, reconcile before retry rather than claiming exactly-once delivery.

Current required jobs include reset/invitation email and receipt OCR. Later jobs include notifications, reminders, imports and PDF/export generation. Schedule reminders from persisted due times with unique recipient/report/revision keys so overlapping workers do not spam. Obsolete work must not change an archived/newer revision or send outdated approval notices. Provide operational retry visibility without exposing tokens or receipt contents.

Emails use Claim branding and trusted links. Configure a real transport and sender explicitly; no paid account or sender/DNS change is authorized by this specification. Local acceptance uses an isolated capture transport to prove reset/invitation contents and token flows without messaging anyone. Real delivery remains unverified until authorized configuration and delivery testing occur. Never claim email was delivered merely because a job was queued.

## Security and operational boundaries

Enforce same-origin checks on cookie-authenticated mutations, including uploads and sensitive auth flows, using a configured origin allowlist and the authentication library's CSRF protections. Reject missing/untrusted origins where required for browser mutations; do not derive trust from caller headers. Secure, HTTP-only, appropriate SameSite cookies; TLS in production; parameterized database queries; bounded request bodies; escaped UI and CSV content; safe receipt/PDF rendering. No client-side check substitutes for server authorization.

Rate limit login, reset, setup, invitations, uploads and expensive OCR by relevant identity/IP/company dimensions. Use a shared persistent limiter across workers, safe retry responses and no account enumeration. Never expose database connection strings, raw SQL errors, reset/session tokens or stack traces in responses/logs. Record safe audit metadata for access-changing and financial decisions. Store credentials in ignored environment files or managed secrets. Define retention and deletion policy explicitly before destructive cleanup; immutable financial history and receipts are not automatically purged by archive.

Preserve required CI/review controls and existing runtime pins. Runtime implementation must update `.neander/compose.yaml` for new environment variables, database/worker/runtime needs without embedding secrets. Production build requires no database. Runtime missing configuration or unavailable services must be accurately reported. Deployment, remote provider setup, messages, main modifications, merges and public release are outside this action.

## Acceptance and evidence plan

| Stage | Required proof before claiming completion |
| --- | --- |
| Step 1 | Review this document against the latest requirements and preserved scope; only documentation changes; commit handled separately by outer workflow. |
| Step 2 | Drop/recreate only an isolated local test DB; migrate from zero with Drizzle committed history; execute integration tests without skips. Test reset expiry/reuse, session list/revoke, revoke-other password changes, concurrent sole-admin removal, publisher mismatch and repeated claim rejection, invitation expiry/reuse, teams/policies, rate limits and origin rejection. |
| Step 3 | Persist/reload multi-line fields and exact ISO exponent/FX examples; prove frozen rounding and invalid precision rejection. Upload image/PDF and compare downloaded original bytes/SHA-256; reject >10 MB and spoofed formats. Exercise OCR success, per-field uncertainty, failure, retry and user-edit races. Test both independent duplicate rules and reasoned exception overrides without deletion. |
| Step 4 | Real route/database integration with two companies, employee/manager/finance/admin identities, unrelated teams, guessed IDs, receipt/OCR/export endpoints and forged role headers. Verify denied reads/writes leave data unchanged, no leaked counts and no cross-company joins. Check desktop/mobile real saves, keyboard navigation, labels, error/loading/empty states and phone receipt capture. |
| Each implementation step | Run `pnpm verify` and relevant production checks, then the authorized feature-branch commit/push workflow; preserve policy/app/production CI and maintainer review. Build with no database configuration or access. No skipped integration test counts as proof. |
| Later acceptance | Full revision approval/concurrency/replay, immutable CSV/PDF batches, import retries, reminders, worker restart recovery, backup restore/receipt-byte comparison, synthetic 200-person use and authorized real-email delivery. |

Test the public health contract without authentication, but do not treat health success as evidence that persistence/auth/OCR works. Production browser assertions must target actual Claim screens, not the starter heading. Use the managed preview for a desktop HTTP smoke check in the outer workflow; it cannot replace the integration and mobile acceptance above. Do not claim CI, production readiness or delivery from a documentation review alone.

## Observed implementation baseline (not acceptance)

At inspection, branch HEAD was `2fc2555` and the tree was clean before this document edit. Existing files provide a dashboard preview, `pg` connectivity, a single raw SQL schema, rudimentary claim read/create routes, CSV formatting and isolated domain helpers. No checks were run in this documentation action.

| Existing entry point | Observed gap against this specification |
| --- | --- |
| `app/dashboard.tsx`, `app/page.tsx`, `app/style.css` | Preview UI and responsive CSS exist; role switcher is cosmetic, draft form does not persist, and setup/error text must not imply unimplemented services work. |
| `app/layout.tsx` | Title currently uses only the project name, not the required page title pattern. |
| `db/client.ts`, `db/repository.ts`, `db/migrate.ts`, `migrations/001_claim.sql` | Raw `pg`, no Drizzle; listing is unscoped and converts amounts through `Number`; schema lacks auth/company policy/team/revision/receipt-byte/job contracts. Fresh-database installation is unproven. |
| `app/api/claims/route.ts` | No authenticated ownership/company guard; caller supplies company/employee identifiers; no full line/FX/receipt workflow. |
| `app/api/export/route.ts` | Trusts role header and caller rows; does not implement authenticated finance scope or immutable batches. |
| `lib/money.ts`, `lib/lifecycle.ts`, `lib/permissions.ts`, `lib/duplicates.ts` | Helpers are partial and not comprehensive route enforcement. Money defaults to two decimals; duplicate key combines hash and fields instead of OR; permissions do not enforce company isolation. |
| `tests/postgres.integration.test.mjs`, `tests/claim-domain.test.mjs` | Database test only checks `SELECT 1` and can skip; domain examples do not prove authenticated routes, revisions, uploads or tenant isolation. |
| `scripts/verify-production.mjs`, `.github/workflows/check.yml` | Browser check still expects “Ready to build.”; CI has no PostgreSQL service for the required fresh-database integration proof. |

Better Auth, Drizzle, invitations/setup/policies, receipt-byte handling, Tesseract.js, durable jobs/email, full revisions/approvals, immutable exports, comments/imports/archive and second-company isolation remain unimplemented or unproven. Existing README/testing/stack notes describe the old slice and are not evidence that these requirements have been met. This specification supersedes their obsolete provider-backed OCR assumption; subsequent implementation should reconcile those notes without removing intentional setup.
