# Claim Expense Claims and Approvals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the persistent, role-secure Claim expense claims and approvals product described in the signed Upwork scope and preserve a reviewable feature branch.

**Architecture:** Next.js App Router with server-rendered pages and route handlers over a SQLite repository layer. Opaque sessions, company-scoped authorization, immutable report revisions, filesystem-backed receipt originals, and durable provider jobs keep state real across restarts while adapters expose missing OCR/email/scheduler credentials as visible blocked or failed states.

**Tech Stack:** Next.js 16, React 19, TypeScript 6, Node 24 `node:sqlite`, pnpm 11.18.0, Playwright, Node test runner, Python repository checks.

**Spec:** `docs/superpowers/specs/2026-11-22-claim-design.md`

## Global Constraints

- Runtime: Node 24.22.3 and pnpm 11.18.0.
- Product remains private; use feature branches and PR review; never merge or publish.
- No fake success states, demo records, paid providers, live FX, money movement, or unapproved service accounts.
- Every company-owned read/write is scoped by `company_id`; submitted revisions are immutable snapshots.
- `pnpm verify`, production checks, and relevant smoke tests must pass before completion.

## Review Focus

- Cross-company user, report, search, export, and file access is denied; test in Task 2.
- Expired/revoked sessions and one-use reset tokens cannot authenticate; test in Task 2.
- Exact money, frozen conversion, duplicate flags, and formula-safe export reconcile; test in Task 4.
- Concurrent/replayed approval and export operations are idempotent and preserve revisions; test in Task 5.
- Missing OCR/email credentials remain visible blocked/failed jobs and never success; test in Task 6.

### Task 1: Runtime, schema, and repository foundation

**Files:**
- Create: `app/lib/db.ts`, `app/lib/migrations.ts`, `app/lib/validation.ts`, `app/lib/ids.ts`, `app/lib/config.ts`
- Create: `app/lib/repositories/*.ts`, `scripts/migrate.mjs`, `tests/db.test.mjs`, `tests/repository.test.mjs`
- Modify: `package.json`, `.env.example`, `.neander/compose.yaml`, `docs/testing.md`

- [ ] **Step 1: Write failing repository tests** for migration creation, company isolation, transaction rollback, and restart persistence.
- [ ] **Step 2: Run `pnpm test tests/db.test.mjs tests/repository.test.mjs` and confirm expected failures.**
- [ ] **Step 3: Implement SQLite connection, migrations, repositories, validation, and isolated test database helpers.**
- [ ] **Step 4: Run the focused tests and confirm they pass.**
- [ ] **Step 5: Commit `feat: add persistent Claim data foundation`.**

### Task 2: Auth, sessions, roles, and company settings

**Files:**
- Create: `app/lib/auth/*.ts`, `app/api/auth/*`, `app/api/admin/*`, `app/lib/repositories/users.ts`, `app/lib/repositories/companies.ts`
- Create: `app/login/page.tsx`, `app/forgot-password/page.tsx`, `app/reset-password/page.tsx`, `app/app/settings/page.tsx`, `tests/auth.test.mjs`, `tests/authorization.test.mjs`

- [ ] **Step 1: Write failing tests** for password hashing, login, expiry/revocation, one-use reset, role matrix, and cross-company denial.
- [ ] **Step 2: Run focused tests and confirm failures are caused by missing behavior.**
- [ ] **Step 3: Implement auth routes, secure cookies, session middleware, role checks, user/team/category/cost-center/policy CRUD, and recovery paths.**
- [ ] **Step 4: Run focused tests and confirm all pass.**
- [ ] **Step 5: Commit `feat: add company auth and role permissions`.**

### Task 3: Claims, receipts, OCR review, policy, and duplicates

**Files:**
- Create: `app/lib/claims/*.ts`, `app/lib/providers/ocr.ts`, `app/api/claims/*`, `app/api/receipts/*`, `app/claims/*`, `tests/claims.test.mjs`, `tests/uploads.test.mjs`

- [ ] **Step 1: Write failing tests** for manual claim validation, upload limits/hash preservation, exact money, explicit FX input, policy exceptions, and duplicate review flags.
- [ ] **Step 2: Run focused tests and confirm failures.**
- [ ] **Step 3: Implement claim/line-item/revision records, protected file storage, OCR job adapter, editable uncertain/failed review states, and exception overrides.**
- [ ] **Step 4: Run focused tests and confirm all pass.**
- [ ] **Step 5: Commit `feat: add claims receipts and policy review`.**

### Task 4: Report workflow and approvals

**Files:**
- Create: `app/lib/reports/*.ts`, `app/api/reports/*`, `app/reports/*`, `tests/reports.test.mjs`, `tests/approval-races.test.mjs`

- [ ] **Step 1: Write failing tests** for workflow transitions, frozen snapshots, manager assignment/fallback, no self/stale/duplicate approval, inactive approver reassignment, correction revisions, and race/replay behavior.
- [ ] **Step 2: Run focused tests and confirm failures.**
- [ ] **Step 3: Implement report state machine, approval audit trail, optimistic version checks, and role-aware queues.**
- [ ] **Step 4: Run focused tests and confirm all pass.**
- [ ] **Step 5: Commit `feat: add report approvals and immutable revisions`.**

### Task 5: Exports, imports, archive, comments, and notifications

**Files:**
- Create: `app/lib/exports/*.ts`, `app/lib/imports/*.ts`, `app/lib/jobs/*.ts`, `app/api/exports/*`, `app/api/imports/*`, `app/api/comments/*`, `app/api/notifications/*`, `app/lib/providers/email.ts`, `app/reports/*`, `tests/exports.test.mjs`, `tests/imports.test.mjs`

- [ ] **Step 1: Write failing tests** for CSV/PDF reconciliation, formula-safe fields, stable export batch/version, import preview/errors/retry, archive/restore, scoped comments, due dates, and blocked email jobs.
- [ ] **Step 2: Run focused tests and confirm failures.**
- [ ] **Step 3: Implement export packet generation, validated CSV import, durable job queue, SMTP adapter, comments/notifications, and archive/restore.**
- [ ] **Step 4: Run focused tests and confirm all pass.**
- [ ] **Step 5: Commit `feat: add exports imports and durable operations`.**

### Task 6: Product UI, responsive behavior, and end-to-end evidence

**Files:**
- Modify: `app/layout.tsx`, `app/page.tsx`, `app/style.css`
- Create: `app/components/*`, `app/app/*`, `app/claims/*`, `app/reports/*`, `tests/e2e/claim.spec.ts`, `docs/evidence-matrix.md`, `docs/bug-sheet.csv`, `docs/handover.md`

- [ ] **Step 1: Write failing Playwright tests** for receipt→OCR review→submit→manager→finance→approved packet/export, returned correction, post-approval revision, mobile layout, and denial states.
- [ ] **Step 2: Run the focused browser tests against the shell and confirm expected failures.**
- [ ] **Step 3: Implement accessible responsive screens, tables/queues, filter/search/pagination controls, error/retry states, and evidence capture hooks.**
- [ ] **Step 4: Run browser tests plus `pnpm verify`, container entrypoint, and production smoke checks.**
- [ ] **Step 5: Commit `feat: ship Claim workflow and evidence docs`.**

### Task 7: Final review and remote handoff

**Files:**
- Modify: `project.json`, docs as needed

- [ ] **Step 1: Re-read the scope and create a pass/fail/partial/not-run checklist against implemented routes and tests.**
- [ ] **Step 2: Run fresh `pnpm verify`, `pnpm audit --prod --audit-level high`, Docker entrypoint, and production smoke checks.**
- [ ] **Step 3: Inspect diff for secrets, sample data, and private notice compliance.**
- [ ] **Step 4: Commit documentation fixes, push `feat/claim-expense-approvals`, and record the exact SHA and check output.**
- [ ] **Step 5: Do not merge main or publish; report Neander import/publish as blocked until the client provides the connected Neander access.**
