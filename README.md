# Claim

Claim is an open-source expense-management app: collect receipts, record exact currency amounts, review employee reports and export approved expenses. It covers expense-report workflows inspired by products such as Expensify, with its own implementation and branding.

![Claim expense workspace](.neander/thumbnail.png)

## Use with Neander

Claim is a reusable [Neander](https://neander.ai) template. Selecting it creates a normal project from a pinned source commit. Initial Publish leaves the migrated database empty unless the project explicitly enables `CLAIM_SAMPLE_DATA=1`. Choose a private setup key of at least 32 characters in the masked Publish prompt. Open Claim from its home page, create your account, enter the setup key, set your expense policy and invite a colleague. If public signup is busy, use the private setup key under **Setting up a company?** on the signup page and continue through the email link. Use separate teammates for manager and finance approvals.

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

Open [localhost:3000](http://127.0.0.1:3000) with the disposable Firebase emulation settings returned by `scripts/test-native-auth.mjs` or use the configured test runner. The fictional Juniper Studio workspace has `admin@claim.test`, `manager@claim.test`, `finance@claim.test`, `sam@claim.test`, `alex@claim.test` and `noor@claim.test`; sign in with your generated `DEMO_PASSWORD`. The fixture includes six expense reports and fictional JPEG, PNG and PDF receipts. Repeating the seed preserves edits and linked account identities.

To start empty, omit seeding and submit your development email at `/sign-up`.
Read its one-time verification link from the local mail outbox:

```sh
mise exec -- pnpm local:signup-link admin@example.test
```

Open the link on your configured local Claim origin, choose your credentials, and
create your company at `/setup` using your private setup key. Keep the one-time
link in your local terminal. The separate `seed:synthetic` performance fixture
creates a large disposable dataset.

## Stack and checks

Next.js App Router, React, TypeScript, PostgreSQL and Drizzle power the app. Neander supplies managed Firebase identity. Original receipt bytes stay in PostgreSQL with access checks and checksums. Local Tesseract and PDF.js extraction suggests values. Exact minor-unit arithmetic, retained exchange rates and frozen revisions preserve report evidence. Claim checks Admin, Manager, Finance and Employee authorization on the server.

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

After checking available PostgreSQL storage, a deployment operator can set
`CLAIM_RECEIPT_CAPACITY_MULTIPLIER` from `1` to `5` and redeploy. The default
is `1`, which allows 1,000 originals or 100 MB per company and half of each
limit per member. The multiplier raises both limits and keeps frozen receipts
intact. Use the managed database backup service when the portable export
exceeds 64 MB.

## Transactional email and background work

Claim uses the Neander-provisioned managed email API and AWS runtime credentials. Its schedule sends pending mail to Neander's queue, reads delivery receipts, creates reminders and processes receipts. Neander can make one more SES submission if the first remains unconfirmed, so two copies are possible. Only eligible local failures can be retried by a company administrator. Historical uncertain sends remain on hold. A scan that exceeds the scheduled time budget can run for up to 60 seconds through the authorized Retry local extraction action. Manual entry remains available. Claim excludes `.test` recipients from delivery, and records provider acceptance separately from inbox delivery.

## License

[MIT](LICENSE). Third-party packages retain their own licenses; bundled OCR data provenance is recorded in [third-party notices](THIRD_PARTY_NOTICES.md). Starter provenance is recorded in [docs/starter-provenance.json](docs/starter-provenance.json).
