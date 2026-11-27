# Claim

Private Claim repository initialized from Neander App Starter.
The starting source is a minimal Next.js/React/TypeScript shell and health route.

## Development

Use Node **24.22.3** and pnpm **11.18.0** (`mise.toml`).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://127.0.0.1:3000. Application source is in `app/`; the display name is in
`project.json`. The public shell builds without a database; account and company operations
require PostgreSQL and return an explicit service error when unconfigured (no demo records).

Copy `.env.example` to ignored `.env.local` and configure `DATABASE_URL`, `BETTER_AUTH_URL`,
`BETTER_AUTH_SECRET` (32+ random characters), `COMPANY_SETUP_KEY` (32+ random characters),
and `EMAIL_OUTBOX_KEY` (at least 32 random characters). Next loads `.env.local` for the web app.
CLI commands read process environment; load your ignored environment locally without printing it.
Apply committed migrations using `pnpm db:migrate`, then create your account at `/sign-up`.
Next open `/setup` and enter `COMPANY_SETUP_KEY` to create the company and first administrator atomically.
The key deliberately permits further separate company bootstraps: restrict its distribution
and remove it from runtime configuration when setup is complete. No existing company can be
joined with the setup key.

Email verification, password resets and invitations persist encrypted messages before returning.
Real email delivery requires `RESEND_API_KEY`, `EMAIL_FROM`, and
`EMAIL_DISPATCH_ENABLED=1` in production. `.test` recipients are always blocked.
Schedule `pnpm email:deliver` every minute or call `POST /api/jobs/tick` with a
Bearer `JOB_TICK_SECRET` of at least 32 characters. Optionally set
`IN_PROCESS_SCHEDULER=1` in production. Keep `EMAIL_OUTBOX_KEY` stable and backed up.
Jobs are deduplicated by event key and claimed before network access. Resend uses
a 10-second timeout and an idempotency key. Acceptance by the provider does not
prove inbox delivery. Uncertain or interrupted sends require reconciliation and
cannot automatically retry. Failed/not-configured jobs are the only manual retry
candidates; automatic retry is bounded to five provider attempts with backoff.
No real mail is sent by acceptance tests.

In the standalone production image, use `node db/migrate.mjs` before rollout and schedule
`node scripts/email-worker.mjs` every minute. Both are included by the build. Do not run
migrations at build time. Configure the database and worker in Neander separately; this checkout
does not provision or publish them. See `.neander/compose.yaml` for environment requirements.

Company settings support four roles, teams and managers, categories, cost centers, receipt
thresholds and currency. Invitations require a matching verified email. Account settings show
sessions and support revocation. Password changes revoke all other sessions; resets revoke all
sessions. Administrative changes serialize per company and retain an audit trail. At least one
active administrator must remain. Company selection only selects among validated memberships.
Auth rate limits are durable and use a shared server bucket rather than trusting forwarded IP
headers; size limits for a larger deployment should be reviewed with its trusted ingress.

Expense reports support exact minor-unit amounts, local receipt extraction, frozen submission
revisions, assigned manager and finance approvals, withdrawal and linked corrections. Finance
exports retain versioned CSV and PDF bytes with checksums for exact re-download; an export is not
a payment record. Claim and export endpoints require a real session and company membership and
never trust role headers, caller identities or caller-supplied export rows.

## Checks

```sh
timeout 900 pnpm verify
# Explicitly disposable LOCAL database only; drops/recreates it and migrates from zero:
TEST_DATABASE_URL=postgresql://127.0.0.1/claim_test_local timeout 900 pnpm test:database
timeout 900 pnpm audit --prod --audit-level high
timeout 900 pnpm exec playwright install chromium
timeout 900 docker build -f .neander/Dockerfile -t neander-app-starter:ci .
timeout 900 python3 scripts/test_entrypoint.py
timeout 900 pnpm test:production
```

The isolated database suite also seeds a synthetic 200-person company with 200
reports and a separate tenant. It checks report history, eight pages of 25,
simultaneous manager/finance sessions and company isolation. Its measured local
route and receipt-backup timings are recorded in [performance notes](docs/performance.md);
they are not production capacity guarantees. See [delivery evidence](docs/delivery-matrix.md)
and the [bug and acceptance sheet](docs/bug-sheet.md) for what has and has not
been checked. See the [service and data disclosure](docs/disclosure.md) for OCR,
email, scheduling, storage, fees and client-agreement details. For a separate synthetic company in a dedicated local
`claim_test_*` or `claim_synthetic_*` database, run
`pnpm seed:synthetic`; it creates real test accounts and approval/export data,
queues encrypted verification and review emails, and refuses non-local or
unexpected database names.

For a managed desktop preview, launch from this checkout directory with
`mise exec -- node node_modules/next/dist/bin/next dev --hostname 127.0.0.1` and
open http://127.0.0.1:3000. Authenticated company screens require an ignored
local environment file and a migrated PostgreSQL database; no demo company is
provided. A live preview/browser check is separate from the route-level tests.

CI runs `policy`, `app` and `production` on pull requests and main pushes. These
cover types, lint, the health contract, repository policy, production build,
container entrypoint and browser smoke tests. See [coverage](docs/testing.md).
Add tests for application behavior as it is implemented.

## Deployment and contributions

`.neander/compose.yaml` and `.neander/Dockerfile` define normal Neander Publish.
Work in feature branches and submit PRs; `main` requires passing CI and maintainer
review. Neander's current Publish flow can push to `main`, so verify it works from
an approved main revision without bypassing branch protection.

This repository remains private. Public release is a maintainer action after
acceptance; see [release procedure](docs/acceptance.md).

## Layout

- `app/`: framework shell and `/api/health`.
- `.github/`: CI, CODEOWNERS and PR checklist.
- `.neander/`: deployment recipe, Dockerfile and entrypoint.
- `scripts/`, `tests/`: verification and repository setup tools.
- `docs/`: technical setup, verification and source provenance.

Third-party packages retain their licenses. No open-source license is supplied
for this private repository; review licensing before public release. Source
provenance is recorded in [starter-provenance.json](docs/starter-provenance.json).

## Create a private project

From this starter checkout, a maintainer with GitHub access and a configured Git
identity runs:

```sh
python3 scripts/repository.py create \
  --repo neanderhq/your-project \
  --title 'Your Project'
```

The tool creates a private repository, initializes its name/provenance and applies
required CI settings with no required approvals or automatic review assignments. It does not invite collaborators. Verify green CI and
the intended account's Neander repository access before handoff. See
[technical kickoff](docs/kickoff.md). The reusable starter itself stays private.

Foundation migrations retain checksummed legacy `001` and `002`, then
baseline the matching Drizzle foundation snapshot in `drizzle/` and apply
subsequent Drizzle migrations in the same locked transaction. Legacy pending outbox contents are
migrated explicitly; interrupted legacy deliveries are marked uncertain.
