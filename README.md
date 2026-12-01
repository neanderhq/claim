# Claim

Claim is an open-source expense-management app: collect receipts, record exact currency amounts, review employee reports and export approved expenses. It covers expense-report workflows inspired by products such as Expensify, with its own implementation and branding.

![Claim expense workspace](.neander/thumbnail.png)

## Use with Neander

Claim is a reusable [Neander](https://neander.ai) template. Selecting it creates a normal project from a pinned source commit with fresh Git history. Initial Publish uses the verified application image, runs PostgreSQL migrations and seeds a fictional studio. Continue with ordinary prompts and republish your changes normally.

Public source includes the app, publishing recipe, migrations, fixtures and read-only CI. Neander's verifier/publisher stays private: it builds and checks committed source, scans the actual image, stores images in Artifact Registry and release metadata/gallery assets in Cloud Storage, then registers the completed release. Source stays on GitHub; no source archive or shared running app is published.

## Run locally

Install [mise](https://mise.jdx.dev), Docker and PostgreSQL client tools. Node **24.22.3** and pnpm **11.18.0** are pinned in `mise.toml`.

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile --ignore-scripts
docker compose -f .neander/compose.local.yaml up -d postgres
cp .env.example .env.local
```

Set `DATABASE_URL=postgresql://claim:claim_local_only@127.0.0.1:18944/claim_local` in `.env.local`, and independently generate `BETTER_AUTH_SECRET`, `EMAIL_OUTBOX_KEY`, `BACKUP_SIGNING_KEY`, `JOB_TICK_SECRET`, `COMPANY_SETUP_KEY` and `DEMO_PASSWORD` with at least 32 random characters each. Set `BETTER_AUTH_URL=http://127.0.0.1:3000`. Keep these values stable and out of Git; changing encryption/signing keys breaks access to prior encrypted mail or signed backups.

```sh
DATABASE_URL=postgresql://claim:claim_local_only@127.0.0.1:18944/claim_local mise exec -- pnpm db:migrate
mise exec -- pnpm db:seed:template
mise exec -- pnpm dev
```

Open [localhost:3000](http://127.0.0.1:3000). The fictional Juniper Studio workspace has `admin@claim.test`, `manager@claim.test`, `finance@claim.test`, `sam@claim.test`, `alex@claim.test` and `noor@claim.test`; sign in with your own generated `DEMO_PASSWORD`. It includes six realistic expense reports across draft, submitted, review, approved and correction states, plus fictional JPEG/PNG/PDF receipts. Repeating the template seed preserves edits and credential hashes.

To start empty instead, omit seeding, register at `/sign-up` and create your own company at `/setup` using your private setup key. The separate `seed:synthetic` performance fixture creates a large disposable dataset and is unnecessary for template use.

## Stack and checks

Next.js App Router, React, TypeScript, PostgreSQL, Drizzle and Better Auth. Original receipt bytes stay in PostgreSQL with access checks and checksums. Local Tesseract/PDF.js extraction proposes values; exact minor-unit arithmetic, retained exchange rates and frozen revisions preserve report evidence. Admin, Manager, Finance and Employee roles are checked server-side.

The app runs on Node/PostgreSQL. Repository verification additionally needs Python 3 and a public pinned YAML parser in a local virtualenv:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install PyYAML==6.0.3
export PATH="$PWD/.venv/bin:$PATH"
```

```sh
TEST_DATABASE_URL=postgresql://claim:claim_local_only@127.0.0.1:18944/postgres mise exec -- pnpm verify
mise exec -- pnpm exec playwright install --with-deps chromium
mise exec -- pnpm test:mobile-input-size
```

The test runner creates and removes only its own `claim_test_*` database on the explicitly supplied disposable loopback service. The original `pnpm test:database` remains available for an explicitly named disposable `claim_test_*` database; it refuses live/non-local targets. Public CI runs application/database checks, mobile-input checks, dependency audits/review, CodeQL and actual production-image security/browser checks.

`.neander/compose.yaml` is the ordinary Publish recipe; `.neander/template.yaml` owns catalog metadata, gallery and verification/seed commands. Migrations run before deployment, never during an HTTP request. See [limitations](docs/limitations.md), [security](SECURITY.md), [testing](docs/testing.md) and [service disclosure](docs/disclosure.md).

## Optional mail and background work

Email requires your own Resend key, verified `EMAIL_FROM` and `EMAIL_DISPATCH_ENABLED=1`; `.test` recipients are never sent. Configure a worker or authenticated tick runner for reliable OCR, reminders and delivery. `IN_PROCESS_SCHEDULER=1` runs ticks only while the application is awake and is unsuitable for reliable jobs on a scale-to-zero runtime. No provider account, external scheduler or paid service is provisioned by the template.

## License

[MIT](LICENSE). Third-party packages retain their own licenses; bundled OCR data provenance is recorded in [third-party notices](THIRD_PARTY_NOTICES.md). Starter provenance is recorded in [docs/starter-provenance.json](docs/starter-provenance.json).
