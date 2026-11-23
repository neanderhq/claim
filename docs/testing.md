# Verification coverage

- `pnpm verify`: TypeScript, ESLint, domain/health tests, repository policy tests, production build and bundled migration/email commands. No database connection is required by this build.
- `TEST_DATABASE_URL=postgresql://127.0.0.1/claim_test_local pnpm test:database`: strictly local disposable database only. The runner rejects unsafe names, remote hosts, connection overrides and the configured application database. It drops/recreates only the named `claim_test_*` database, applies every committed migration from zero, replays migration history, then invokes actual route handlers with Better Auth, Drizzle and PostgreSQL. Missing database configuration is a failure, never a skipped test.
- Integration coverage: email/password authentication, hashed verification identifiers, encrypted durable reset/invitation mail, email verification, one-time invitation acceptance, expired/used reset tokens, old password rejection, password-change/reset session revocation, session listing/revocation, company setup key/origin guards, role checks, sole-admin concurrency, company-isolated settings, teams and relational foreign keys. Claims/exports fail closed until Step 3.
- CI `app` provisions PostgreSQL 17 for the same fresh-install acceptance command, followed by normal verification and dependency audit. `policy` and `production` requirements remain intact.
- `pnpm test:production`: Docker-built image health/404/static assets/restart and desktop/mobile shell checks. Requires Docker and installed Playwright Chromium. Its public page uses `Workspace · Claim` and `Welcome to Claim`. This check does not replace signed-in browser acceptance.

Tests never send mail externally. The email delivery worker still needs real Resend configuration, explicitly enabled production dispatch and scheduling; a queued message does not establish inbox delivery. This checkout does not claim managed database hosting or provider readiness. Ask the coordinating workflow to use its managed preview for the desktop HTTP smoke check, and verify signed-in setup/settings/account/invitation workflows on desktop and mobile before acceptance.

Legacy domain tests describe earlier report helpers, not full Step 3 report acceptance. Receipt uploads/OCR, complete reports/revisions, FX and export workflows are still pending.

All checks must be time bounded (for example `timeout 900 pnpm verify`). On a machine
where the pnpm executable embeds another Node version, invoke the pinned runtime
explicitly for the local targeted checks: `mise exec -- node node_modules/typescript/bin/tsc --noEmit`.
The isolated database runner sets delivery off and uses captured fetch responses,
never actual provider requests. Delivery coverage includes deduplication, rollback,
SKIP LOCKED concurrency, QA address blocking, missing config, disabled dispatch,
provider request shape and uncertain-send recovery. Full verification and browser
acceptance are performed separately by the outer workflow.

## Batch A targeted evidence — 2026-11-23

The final targeted run used pinned Node 24.22.3 directly (the globally installed
standalone pnpm executable currently embeds Node 26). The five PostgreSQL tests
passed with zero failures/skips in 1.557 seconds (command elapsed 1.85 seconds).
They install an empty isolated database and replay both migration histories, then
exercise authentication, company boundaries and concurrent admin removal,
delivery deduplication/rollback, committed concurrent claims, five-attempt backoff,
manual retry restrictions, scheduler authentication, QA blocking and captured
Resend requests. Failure injection also proves account and invitation mutations
roll back when required email cannot be queued.

Commands actually run, each with a time limit:

- `timeout 180 env TEST_DATABASE_URL=postgresql://127.0.0.1/claim_test_batch_a mise exec -- node --import tsx scripts/test-database.ts` — five passed, zero skips.
- `timeout 120 mise exec -- node node_modules/typescript/bin/tsc --noEmit` — passed, 0.95 seconds.
- `timeout 120 mise exec -- node node_modules/eslint/bin/eslint.js server db app/foundation-ui.tsx app/api tests/foundation.integration.ts scripts/build-runtime.mjs scripts/email-worker.ts scripts/test-database.ts instrumentation.ts` — passed, 0.92 seconds.
- `timeout 120 env -u DATABASE_URL -u BETTER_AUTH_SECRET -u COMPANY_SETUP_KEY mise exec -- node scripts/build-runtime.mjs` — bundles built.
- A bounded 30-second import of the two bundled runtime modules with those variables unset passed; no database was opened and no worker was run. Bundle/import commands together took 0.02 seconds.

Full `pnpm verify`, the Next production build without a database, audit, Docker
and browser checks were deliberately deferred to the coordinating workflow.
Use the managed preview for the desktop HTTP smoke check; no server was started
in this batch. No emails, commits, pushes, PRs or publication were performed.

## Outer workflow handoff

No full suite, full Next production build, audit or production browser test was run
in this batch-only action. CI configuration includes the required real PostgreSQL
service; green CI has not been observed. No server was started, no mail was sent,
and no commit/push/merge/publication was performed. Ask the parent to use its
managed preview tool for a desktop HTTP smoke check of this chat's app.

Launch from `/Users/ibrahimghost/neander-projects/claim`:

```sh
mise exec -- node node_modules/next/dist/bin/next dev --hostname 127.0.0.1
```

URL: http://127.0.0.1:3000. Authentication/company operations require the ignored
local environment and migrated PostgreSQL; an unconfigured service reports that
state explicitly. This command is supplied for the outer workflow, not run here.

Recommended exact full-suite command from that same directory (requires Docker
and Playwright Chromium; the isolated DB is recreated). The explicit PATH keeps
script child processes on Node 24 even with the current standalone pnpm binary:

```sh
timeout 900 env PATH="$(mise where node)/bin:$(mise where pnpm):$PATH" TEST_DATABASE_URL=postgresql://127.0.0.1/claim_test_batch_a sh -c 'pnpm test:database && env DATABASE_URL= BETTER_AUTH_SECRET= COMPANY_SETUP_KEY= EMAIL_OUTBOX_KEY= EMAIL_DISPATCH_ENABLED=0 IN_PROCESS_SCHEDULER=0 pnpm verify && pnpm audit --prod --audit-level high && docker build -f .neander/Dockerfile -t neander-app-starter:ci . && python3 scripts/test_entrypoint.py && pnpm test:production'
```

The overall 900-second bound applies to every child command. `pnpm verify` builds
with database/auth values explicitly empty, preventing ignored local environment files from injecting build-time configuration. Do not use an application database for acceptance.
