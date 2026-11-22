# Claim Expense Claims and Approvals Design

## Intent

Claim is a private, independently branded expense claims and approvals product for companies of up to 200 people. It must persist company, people, claims, receipts, policy decisions, approval revisions, exports, notifications, and background-job outcomes so a restart or expired session does not lose work. The product excludes money movement, reimbursement execution, banking, live FX, accounting/HRIS sync, legal e-signatures, and analytics/BI.

## Goals

- Authenticate users with password recovery, revocable sessions, and company isolation.
- Support admin, finance, manager, and employee permissions with teams, categories, cost centers, receipt thresholds, and company currency.
- Capture manual claims and image/PDF receipts; preserve originals and expose OCR as a reviewable provider result with editable uncertain/failed states.
- Use exact decimal money, explicit frozen FX rates/dates, policy exceptions, duplicate review flags, and override reasons.
- Route immutable report revisions through draft, submitted, manager review, finance review, changes requested, approved, exported, and archived states with no self/stale/duplicate approvals.
- Produce finance-only CSV and PDF packets with immutable IDs, totals, receipt references, approval history, and export batch/version tracking.
- Provide comments, scoped notifications, due dates, queues, filters, pagination, validated CSV import, archive/restore, durable jobs, visible failure/retry states, and secure file access.
- Provide evidence-oriented tests and handover documentation without claiming unavailable provider or Neander capabilities.

## Non-goals and anti-goals

No payment, reimbursement, cards, bank feeds, travel booking, invoicing, bill pay, live exchange-rate feed, tax/accounting compliance, HRIS/accounting sync, legal signature, fake OCR, demo-only records, or silent success when email/OCR/storage providers are not configured.

## Constraints

- Next.js App Router, React 19, TypeScript, Node 24.22.3, pnpm 11.18.0.
- Private repository; feature branch and pull request workflow; do not merge main or publish.
- Persistent local SQLite database through Node's `node:sqlite` runtime API, with migrations tracked in source and isolated test databases.
- Uploaded files stored under a configured data directory with path traversal protection, content/size validation, SHA-256 hashes, and immutable original metadata.
- Provider credentials remain in ignored `.env.local`; no secrets in source or logs.
- OCR, email, and scheduler are adapter boundaries. Missing credentials produce durable `blocked`/`failed` jobs and user-visible states; they never report success.

## Approaches considered

1. **Local SQLite plus provider adapters (chosen).** Uses the repository's Node runtime, keeps persistence real and inspectable, and supports deterministic tests without paid accounts. External email/OCR can be enabled later through environment-backed adapters.
2. **Managed hosted database and SaaS integrations.** Better multi-instance operations, but unavailable Neander credentials and provider approvals would make the implementation unverifiable and would add unapproved cost.
3. **In-memory or browser-only demo.** Fastest to sketch, but violates persistence, authorization, restart recovery, and real-integration requirements.

The chosen approach is the only one that satisfies the written scope with the access currently available. The application will report provider and Neander limitations as evidence instead of masking them.

## Product model

A company owns users, teams, categories, cost centers, policies, claims, reports, receipts, approval revisions, comments, notifications, exports, import runs, and background jobs. Every query is scoped by `company_id`; every mutating action checks role, record ownership, revision version, and actor identity. Claim edits create revisions; submitted revisions snapshot line items, receipts, policy, and conversion inputs. Corrections withdraw the old approval and create a linked revision.

Claims contain integer minor-unit amounts, ISO currency codes, explicit conversion rate/date when needed, exact company-currency minor units, and policy/duplicate exceptions. Reports aggregate immutable claim snapshots. Exports have stable batch/version identifiers and are idempotent on retry. File downloads re-check authorization and hash metadata.

Sessions are opaque random tokens hashed in SQLite with expiry and revocation. Password reset tokens are one-use, expiring, and persist a job outcome. Email jobs use SMTP when configured and otherwise remain visibly blocked. OCR jobs use an HTTP adapter when configured and otherwise remain reviewable/failed with manual entry available.

## Delivery surface

- `/login`, `/forgot-password`, `/reset-password`, `/app` dashboard, `/claims/new`, `/claims/[id]`, `/reports/[id]`, `/settings`, and role-aware admin/finance views.
- Route handlers for auth, users, teams, policies, claims, receipts, OCR review, approvals, comments, imports, exports, files, notifications, and jobs.
- SQLite schema/migrations, validation utilities, exact-money helpers, policy/duplicate evaluators, export generators, provider adapters, and test fixtures.
- Seed command creates only an explicitly requested isolated test company; no production demo records.
- `docs/evidence-matrix.md`, `docs/bug-sheet.csv`, and `docs/handover.md` document run status and provider/platform limitations.
