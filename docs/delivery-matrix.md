# Claim delivery matrix

Evidence in this matrix is limited to checked-in route, database, domain, and
policy tests. `Pass` means the cited test exercises the stated requirement;
partial assertions and work that needs a real browser, provider, or hosting
environment remain `Partial` or `Not run`.

| Requirement (source: agreed `claim-scope.md`) | Status | Evidence or remaining proof |
| --- | --- | --- |
| Agreed product scope and security requirements | Partial | Compared with `~/Desktop/Consegna-Sourabh/review-22nov/claim-scope.md`; browser, hosted and user-supplied delivery evidence remains outstanding. |
| Step 2: PostgreSQL/Drizzle install from empty, ordered migrations (§2, §16) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”; `tests/schema-parity.test.mjs` — “Drizzle schema matches generated migrations without new SQL”. |
| Step 2: password authentication, verification/reset, sessions and revocation (§3, §16) | Pass | `tests/foundation.integration.ts` — “reset expired/used tokens, password changes and session revocation”. |
| Step 2: sole-admin protection, setup key, rate limits and origin checks (§4, §16) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”. |
| Step 2: roles, teams, categories, cost centers, policy, currency and invitations (§4, §16) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”. |
| Step 3: report lines, exact minor-unit money, FX and frozen calculations (§5–7) | Pass | `tests/claims.integration.ts` — “recipe exact money: half-even ties, ISO exponents, 12-digit rates and 18-digit fractions”; “draft reports persist every line field and freeze decimal FX, date, exponents and conversion”. |
| Step 3: original image/PDF receipts, size/MIME checks, hashes and OCR (§8–9) | Pass | `tests/claims.integration.ts` — “uploads validate bytes/type/size and preserve exact PostgreSQL originals and hashes”; “real local OCR extracts expected fields from PNG, JPEG, scanned PDF and text PDF; late jobs never replace edits”. |
| Step 3: visible exceptions, duplicate checks and reasoned overrides (§10) | Pass | `tests/claims.integration.ts` — “duplicates remain intact, threshold equality blocks missing receipts, reviewer reasons bind current evidence”. |
| Step 4: server-side membership, ownership, team and company access (§4, §15) | Pass | `tests/claims.integration.ts` — “routes and downloads enforce own/team/company access, same origin, active membership and rate limits”; “foreign company, role and object denials preserve tenant boundaries”. |
| Step 4: responsive, accessible Claim UI and real saves (§1, §16) | Partial | Authenticated Playwright walkthrough screenshots captured from the production build (`pnpm build` then `pnpm start` on `http://127.0.0.1:3000`): `docs/screenshots/01-owner-desktop.png`, `docs/screenshots/02-owner-390.png`, `docs/screenshots/03-manager-desktop.png`, `docs/screenshots/04-manager-390.png`, `docs/screenshots/05-finance-export-desktop.png`, `docs/screenshots/06-finance-export-390.png`, `docs/screenshots/07-admin-desktop.png`, and `docs/screenshots/08-admin-390.png`. Full-page screenshots show the owner submission, manager approval, finance export batch with totals and CSV/PDF download actions, and saved admin policy. Report states use human labels. Published-site and real-phone acceptance remain blocked. |
| Data: identity, company, membership, team and assignments (§3) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”; claims route scope test above. |
| Data: category, cost center, receipt policy and invitation records (§3) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”. |
| Data: report ownership, version and state (§3) | Pass | `tests/claims.integration.ts` — “draft reports persist every line field and freeze decimal FX, date, exponents and conversion”; workflow test below. |
| Data: immutable revision snapshots and content hashes (§3, §6) | Pass | `tests/claims.integration.ts` — “report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles”. |
| Data: receipt linkage and original-byte integrity (§3, §8) | Pass | `tests/claims.integration.ts` — “uploads validate bytes/type/size and preserve exact PostgreSQL originals and hashes”. |
| Data: OCR evidence, attempts and user correction provenance (§3, §9) | Pass | `tests/claims.integration.ts` — “OCR Use fills only empty fields and records per-field provenance”; OCR success/failure tests above. |
| Data: exception evidence and reviewer decisions (§3, §10) | Pass | `tests/claims.integration.ts` — “duplicates remain intact, threshold equality blocks missing receipts, reviewer reasons bind current evidence”. |
| Data: revision-bound approval history (§3, §6) | Pass | `tests/claims.integration.ts` — “withdrawal, changes requested and inactive approver reassignment create auditable fresh approval paths”. |
| Data: comments and visibility (§3, §11) | Pass | `tests/claims.integration.ts` — “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped” checks author edit/history, denied edit by another user, removal history and hidden removed body. Comment history is included in backup/restore. |
| Data: immutable export selection, bytes and checksums (§3, §12) | Pass | `tests/claims.integration.ts` — “report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles”. |
| Data: durable jobs, safe audit and import idempotency (§3, §13) | Pass | `tests/foundation.integration.ts` — “reset expired/used tokens, password changes and session revocation” checks that password, reset and session tokens stay out of foundation audit; claims “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped” checks comment text, receipt bytes/hash, OCR raw text and amounts stay out of foundation and report audit rows. |
| Roles: employee own drafts, receipts, submission and history (§4) | Pass | `tests/claims.integration.ts` — “routes and downloads enforce own/team/company access, same origin, active membership and rate limits”; revision workflow test. |
| Roles: manager assigned-team scope and no self-approval (§4) | Pass | `tests/claims.integration.ts` — route scope and “withdrawal, changes requested and inactive approver reassignment create auditable fresh approval paths”. |
| Roles: finance company review, overrides and exports (§4) | Pass | `tests/claims.integration.ts` — “foreign company, role and object denials preserve tenant boundaries”; immutable batch test. |
| Roles: admin settings, oversight and permitted reviewer assignment (§4) | Pass | `tests/foundation.integration.ts` — “empty-install migrations, real authentication, company administration and isolation”; claims reviewer reassignment test. |
| Workflow: submit freezes revision and assigned reviewer (§6) | Pass | `tests/claims.integration.ts` — “report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles”. |
| Workflow: manager review, finance review and approval decisions (§6) | Pass | Same claims revision/approval test. |
| Workflow: requested changes, owner revision and resubmission (§6) | Pass | `tests/claims.integration.ts` — “withdrawal, changes requested and inactive approver reassignment create auditable fresh approval paths”. |
| Workflow: approved report export and immutable download (§6, §12) | Pass | `tests/claims.integration.ts` — “report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles”. |
| Workflow: archive and restore prior exported state (§6, §11) | Pass | `tests/claims.integration.ts` — “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped”. |
| Workflow: stale edits, replay rejection and concurrent decisions (§5–6) | Pass | Claims revision/approval test; “draft reports persist every line field and freeze decimal FX, date, exponents and conversion”. |
| Workflow: complete revision evidence after correction (§6, §12) | Pass | Claims revision/approval test includes correction and export evidence. |
| Money: ISO exponents, precision rejection, half-even rounding, frozen manual rates (§7) | Pass | Claims exact-money and draft-persistence tests above. |
| Receipts: byte/type/10 MB boundary and original hash (§8) | Pass | Claims upload test above. |
| OCR: success, uncertainty/failure, bounded retry and edit race (§9) | Pass | Claims OCR tests above. |
| Duplicates: independent signals, no automatic deletion, reviewer reason (§10) | Pass | Claims duplicate test above. |
| Exports: CSV/PDF snapshot, stable downloads and no payment claim (§12) | Pass | Claims immutable batch test; UI copy and export contract are also present in `app/claims-ui.tsx`. |
| Search, filters, comments and page/count permission parity (§11) | Pass | Claims “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped” covers varied report titles and merchants, private tenant search, comments and scope. Browser interaction is listed separately below. |
| CSV imports: validation, row errors and safe idempotent retry (§11) | Pass | Claims “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped”; “expense CSV preview ignores a removed line when checking possible duplicates”. |
| Reminders: deduplicated persisted due-date work under backlog (§13) | Pass | `tests/claims.integration.ts` — “reminder queue survives overdue backlog, approval queue and date filters share report evidence, totals count reports by currency”. |
| Backup/restore: strict membership, snapshots, export hashes and receipt bytes (§14) | Pass | Claims “operations filters…” test and “three 9.9 MB receipts are backed up once each and restore under the size limit”. |
| Synthetic acceptance: 200 people, representative history, second tenant (§15–16) | Pass | `tests/claims.integration.ts` — “reusable synthetic 200-person seed keeps real report workflows, totals, backup and tenant isolation bounded”. |
| Synthetic acceptance: all report pages unique and counts stable (§11, §15) | Pass | Same 200-person claims test reads all eight pages of 25 and asserts 200 unique IDs. |
| Synthetic acceptance: concurrent manager and finance sessions (§4, §15) | Pass | Same 200-person claims test issues both approval-queue requests concurrently using separate authenticated sessions. |
| Database-free production build (§2) | Pass | `timeout 900 env PATH=<pinned Node 24 and pnpm 11> DATABASE_URL= BETTER_AUTH_SECRET= COMPANY_SETUP_KEY= EMAIL_OUTBOX_KEY= EMAIL_DISPATCH_ENABLED=0 IN_PROCESS_SCHEDULER=0 pnpm build` completed successfully. |
| First-run account and company setup | Pass | Start at `/sign-up`, then open `/setup` and provide `COMPANY_SETUP_KEY`; documented in `README.md`. Real email delivery requires `RESEND_API_KEY`, `EMAIL_FROM`, and `EMAIL_DISPATCH_ENABLED=1` in production. |
| Real provider email delivery and inbox confirmation (§13, §15) | Not run | Integration tests capture/no-op external delivery. No provider credentials, email send, or inbox check was used. |
| Neander runtime, deployment capacity and hosted platform behavior (§2, §14) | Blocked | No hosted runtime was inspected or changed; user access and environment details are needed. |
| Desktop and mobile real-user workflow (§16) | Not run | Requires the coordinating chat's managed preview and authenticated browser checks. |
| Restored copies reject policy, invite, member, assignment and OCR retry writes without queuing mail | Pass | `tests/claims.integration.ts` — “operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped”. |
| Removed receipt lines do not create duplicate warnings for replacement lines | Pass | `tests/claims.integration.ts` — “duplicates remain intact, threshold equality blocks missing receipts, reviewer reasons bind current evidence”. |
| Admin fallback override and corrections after policy changes | Pass | `tests/claims.integration.ts` — “fallback administrator can override, receives finance assignment, and correction survives a policy change”. |
| Overdue reminders use calendar week boundaries | Pass | `tests/claims.integration.ts` — “reminder queue survives overdue backlog, approval queue and date filters share report evidence, totals count reports by currency”. |
| Reassigned and fallback finance approvers receive durable approval emails | Pass | `tests/claims.integration.ts` — approval email and inactive reassignment tests. |
| Finance reviewer receives one manager-decision notice; fallback admin receives assignment notice | Pass | `tests/claims.integration.ts` — “approval decisions queue private, company-attributed emails once per transition”; “fallback administrator can override, receives finance assignment, and correction survives a policy change”. The email assertion unseals every company delivery job and filters by report link and finance recipient. |
| Synthetic timing bounds and backup/restore comments reconciliation | Pass | `tests/claims.integration.ts` — “reusable synthetic 200-person seed keeps real report workflows, totals, backup and tenant isolation bounded”. |
| New password differs from the current password; sole admin rights survive reset | Pass | `tests/foundation.integration.ts` — “reset expired/used tokens, password changes and session revocation”. |
| Formula-safe CSV export | Pass | `tests/claims.integration.ts` — “report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles”. |
| Line form draft storage survives a 401/reload and clears after a successful save | Pass | `tests/line-draft-storage.test.mjs` — “line draft remains and refills fields after a 401, then clears after a successful save”; `app/claims-ui.tsx` uses this storage helper. Real browser acceptance remains outstanding in the UI row above. |
| Durable email worker processes queued work after process restart | Pass | `tests/foundation.integration.ts` — “durable Resend queue, dedupe, transaction rollback, claims and uncertain sends without external mail”; the test starts a fresh worker process attached to the test database. |
| Neander account email | Blocked | The user must provide the account email or identify the Neander account to verify. |
| Test preview/published | Blocked | Requires the user to provide/publish the preview URL, walkthrough and secure role logins; real-phone acceptance also needs the user. |
| Published URL, walkthrough, secure role logins and actual-phone acceptance | Blocked | These require the owner to provide/publish the site, walkthrough, role credentials and a real phone check. No credentials or publication supplied here. |
| OCR/runtime provider, access and license disclosure; email/provider and hosting fees | Partial | See [service and data disclosure](disclosure.md), including Neander hosting and the rule that no paid Neander plan/domain is included without written agreement. Provider terms, sender domain, retention and hosting approval remain outstanding. |

## Scope and evidence limits

The acceptance database run used an isolated local PostgreSQL database, installed
migrations from zero, replayed migrations as a no-op, and ran 6 foundation plus
24 claims tests with zero skips on Node 24. `pnpm verify` passed, including a
database-free production build. PR #2 CI was green on commit `5e57426`. The
container production check could not run because Docker was unavailable. Desktop/mobile
browser checks, real email delivery, and hosted Neander checks were not run in this
batch. Authenticated desktop/mobile browser acceptance and client agreement for
hosted/provider terms remain outstanding.
The synthetic timing in [performance notes](performance.md) is a single local
database/route measurement, not a capacity guarantee.
