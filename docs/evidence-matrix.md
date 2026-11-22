# Claim requirement evidence matrix

Statuses mean `Pass` for locally verified behavior, `Partial` where code exists but an external dependency or acceptance case remains, `Not run` where a test requires a provider/device/workspace, and `Blocked` where the required external access is unavailable.

| Requirement | Status | Evidence / remaining action |
|---|---|---|
| Company workspace, currency, receipt threshold | Pass | SQLite `companies`/`policies`; `/api/admin/settings`; migrations |
| Admin, finance, manager, employee roles | Pass | Session role checks and approval/export authorization |
| Teams, categories, cost centers | Partial | Catalog persistence and admin API are present; no published Neander admin walkthrough |
| Employee own claims and manager/finance queues | Partial | Company and owner scoping is enforced; assigned-manager UI evidence awaits published workspace |
| No self approval and stale/replay rejection | Pass | `workflow.ts`, optimistic version guards, `acceptance-run.json` |
| Receipt image/PDF upload validation and original preservation | Pass | `storage.ts`, upload route, SHA-256 evidence |
| OCR with editable uncertain/failed states | Partial | HTTP provider adapter and manual review route; provider credential is Blocked |
| Exact decimal money and explicit frozen FX input | Pass | `money.ts`, domain tests, claim snapshot fields |
| Missing fields, thresholds, duplicate review flags | Partial | Validation and exception fields exist; broader representative dataset review remains Not run |
| Report draft/submit/manager/finance/changes/approved/exported/archived states | Pass | Workflow transitions and route handlers |
| Frozen submitted line items, receipts, rate and policy | Pass | Immutable `report_revisions.snapshot_json` |
| Inactive approver reassignment and fallback | Partial | Fallback manager notification exists; published reassignment walkthrough is Not run |
| Finance-only CSV/PDF packet with IDs, totals, receipts and approval history | Pass | `exports.ts`, versioned storage, formula-safe CSV cells, download route |
| Export batch/version re-download identity | Pass | Unique `(report,revision,format,version)` export rows |
| Correction preserves prior approval and creates reapproval revision | Pass | `/api/reports/[id]/revise`, withdrawn revision, renewed submit path |
| Comments and scoped notifications | Partial | Report comments and durable notification/job primitives exist; full multi-role notification walkthrough is Not run |
| Due-date reminders and durable jobs | Partial | Reminder jobs survive restart; scheduler execution depends on Neander/runtime scheduling |
| Search, filters, pagination, exact totals | Partial | Search endpoint and scoped queues exist; large UI pagination evidence is Not run |
| CSV import preview, row errors, duplicate-safe commit | Partial | `/api/imports` preview/commit path exists; 200-row browser walkthrough is Not run |
| Archive/restore claims and reports | Pass | Archive routes preserve records and clear `archived_at` on restore |
| Real invitations and password reset emails | Partial | Invitation/reset tokens and queued provider jobs are implemented; SMTP is Blocked |
| Safe uploads, permissions, atomic updates, retained drafts | Pass | Path validation, company predicates, transactions and version guards |
| 200-person synthetic dataset and timing report | Pass | `scripts/evidence.mjs`, `docs/evidence/acceptance-run.json` |
| Second-company isolation | Pass | Evidence database returns independent 200-row company scopes |
| Backup/restore with matching receipt bytes | Pass | Evidence SHA-256 and byte comparison are true |
| Concurrent approval/export/replay checks | Partial | Stale optimistic race evidence passes; full hosted multi-session/device run is Not run |
| Published URL, secure role logins, actual phone test | Blocked | Requires Neander workspace/publish access |
| All bugs, screenshots, logs, retest status | Partial | `docs/bug-sheet.csv`, `docs/evidence/`; published platform screenshots remain Blocked |
| Public release | Not run | Repository remains private; no main merge or visibility change authorized |
