# Claim scope, baseline gaps and evidence

## Product scope

Claim is an Expensify-style expense claims and approvals workspace for a company of up to 200 people. The accepted scope covers a company workspace with admin, finance, manager and employee roles; teams, categories, cost centers, thresholds and company currency; receipt image/PDF capture with provider-backed OCR; manual claims with line items and notes; exact decimal amounts and explicit foreign exchange rate/date; visible policy, required-field and duplicate exceptions; a draft → submitted → manager review → finance review → changes requested → approved → exported → archived lifecycle; immutable approval history with no self-approval and stale/replay protection; finance-only CSV/PDF packets with immutable report/revision identifiers; comments, queues, search, pagination, notifications, reminders, imports, archive/restore and durable jobs.

Money movement, reimbursement execution, banking/cards, bank feeds, travel booking, invoicing/bill pay, live FX, tax/accounting compliance engines, HRIS/accounting sync, legal e-signatures and analytics/BI are excluded.

## Exact starter baseline gaps

The starter had only a Next.js App Router shell, a health route, a placeholder page and repository/production smoke checks. It had no database, migration, business schema, authentication, role/company permissions, claims, receipts, OCR, approvals, exports, comments, imports, archive/restore or product tests. No external provider, Neander database, email sender, object storage, scheduler or OCR account was configured.

## Implemented slice in this branch

- A responsive Claim dashboard with queue, status filters, search, totals, role switcher, visible exceptions, approval guardrails and a draft form.
- Deterministic preview data only when `DATABASE_URL` is absent. The UI labels preview mode and the create form explains that it is not persistent.
- PostgreSQL-backed schema and explicit SQL migration for companies, users, claims, line items, receipts, approval events, comments and export batches. `db/migrate.ts` applies the migration.
- Claim API read/create boundaries. A configured but unavailable PostgreSQL connection returns a visible 503/error; it never silently falls back to demo data.
- Pure TypeScript rules for minor-unit money, quantity rounding, explicit FX conversion, role-scoped visibility/export, lifecycle transitions, no self-approval/stale revision guards, duplicate keys and formula-safe CSV export.
- Finance/admin-only CSV endpoint that includes report ID, revision ID and approval history columns.

## Explicit limitations and evidence status

Partial: authentication, password recovery, sessions, invitations, real role assignment, second-company isolation, file upload/content scanning, OCR, receipt byte storage, email notifications, reminder scheduler, CSV import, pagination at scale, PDF packets, backup/recovery and concurrent browser acceptance are not implemented. The migration is production-shaped but has not been run against a live PostgreSQL service in this environment.

Not run/blocked: Neander hosting/database access, paid-plan/domain checks, provider sender/DNS/storage/OCR costs, 200-person performance dataset, actual phone/browser walkthrough, real email delivery, backup restore with byte comparison and production deployment. No credentials or provider accounts were created. The repository remains private and no client message, publish, merge or main-branch operation was performed.

## Provider, access and cost disclosure

This branch uses Next.js, React, TypeScript, `pg` and PostgreSQL when `DATABASE_URL` is supplied. It uses no OCR, email, storage, FX or scheduler provider. Those capabilities require an approved provider account, sender/domain and DNS access, storage retention/limits, job runtime and cost decision. Neander hosting/database and any build credits were not accessible from this local run, so no hosting or provider capability is claimed.

## Evidence matrix

| Area | Status | Evidence |
| --- | --- | --- |
| Dashboard and deterministic preview | Partial | `app/page.tsx`, `app/dashboard.tsx`, `lib/demo-data.ts` |
| Money, FX and rounding rules | Pass (unit rules) | `lib/money.ts`, `tests/claim-domain.test.mjs` |
| Permissions and finance export guard | Pass (unit/API boundary) | `lib/permissions.ts`, `app/api/export/route.ts` |
| Lifecycle, no self approval, stale replay | Pass (unit rules) | `lib/lifecycle.ts`, `tests/claim-domain.test.mjs` |
| Duplicate flag key | Pass (unit rule) | `lib/duplicates.ts`, `tests/claim-domain.test.mjs` |
| PostgreSQL schema/migration | Partial | `migrations/001_claim.sql`, `db/migrate.ts`; live DB not available |
| OCR, email, auth, uploads, jobs, PDF/imports | Not implemented | Provider/access decision required |
| Neander publish and production acceptance | Not run | No Neander credentials or publication requested |
