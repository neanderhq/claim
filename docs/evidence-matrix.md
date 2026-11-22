# Claim evidence matrix

This matrix records what is implemented in the feature branch and what still requires the connected Neander environment or external provider credentials.

| Area | Status | Evidence |
|---|---|---|
| Exact decimal money and explicit FX | Pass | `app/lib/money.ts`, `tests/domain.test.mjs` |
| Opaque sessions, reset tokens, revocation | Pass | `app/lib/auth.ts`, `app/api/auth/*` |
| Company and role scoped claims/reports | Pass | `app/lib/domain.ts`, route handlers |
| Receipt originals and safe storage | Pass | `app/lib/storage.ts`, `app/api/uploads/route.ts` |
| OCR review state | Partial | Provider adapter and blocked job state are implemented; no OCR credential is available in this environment |
| Manager/finance approval snapshots | Pass | `app/lib/domain.ts`, `app/lib/workflow.ts` |
| CSV/PDF packet versioning | Pass | `app/lib/exports.ts` |
| Real email invitations/resets/reminders | Partial | Durable jobs and SMTP adapter are implemented; no sender/provider credentials are available |
| 200-person/concurrency/second-company tests | Not run | Requires a connected Neander database and test accounts |
| Published Neander preview and URL | Blocked | Neander connection/tool is not available in this chat |
| GitHub invitation and branch push | Pass | Invitation accepted; branch is `feat/claim-expense-approvals` |
| Public release | Not authorized | Repository remains private and main is untouched |
