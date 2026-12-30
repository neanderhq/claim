# Verification

Use the Node/pnpm versions in `mise.toml` and the public Python virtualenv setup in README for `test:policy` (PyYAML6.0.3). `pnpm verify` runs types, lint, all application tests, the public repository check and the production build. Supply `TEST_DATABASE_URL` pointing to an owned disposable loopback PostgreSQL service. The test wrapper creates a uniquely named `claim_test_*` database, runs the original database suites, and drops only that database in cleanup. It never resets the configured application database.

`pnpm test:unit` runs the unit checks without a database. `pnpm test:database` runs the foundation, claims and small-company database checks, including authentication through the official Firebase Auth emulator, tenant and role refusals, uploads, OCR, approval revisions, exact exports, imports and backup restoration. The large fictional performance seed runs only against an explicit disposable `claim_test_*` database.

`pnpm test:mobile-input-size` checks existing routes at 390px against the built standalone app. `pnpm test:production` checks the actual Docker image's public shell, static files and restart behavior.

`pnpm test:template` receives `NEANDER_TEMPLATE_IMAGE`, `NEANDER_TEMPLATE_TEST_DATABASE_URL` and generated configuration secrets. It cold-installs pinned Chromium, starts the actual unprivileged image with the runner secret bundle and a real local TLS terminator, then verifies seeded sign-in across four roles, tenant/Origin refusals, original receipt bytes, image/PDF OCR, finance CSV/PDF exports, actual desktop/mobile UI and an edit surviving reseed/restart. Its optional `CLAIM_CAPTURE_DIRECTORY` writes repository gallery captures from that fictional workspace. It removes only its own containers and local runtime files.

The built-app test uses native AWS signing against a loopback managed email API and Scheduler fixture. Pass `CLAIM_CAPTURE_STANDALONE=1` with `CLAIM_CAPTURE_DIRECTORY` to reuse the capture recipe on a locally built standalone app. The production-image check runs by default.

The private release verifier additionally uses the pinned normal Publish migration helper on a fresh PostgreSQL database. Public CI stays read-only, includes no cloud credentials, and scans the actual runtime image at all advisory severities plus embedded secrets. Full dependency audits include development dependencies. Clean reports are revision/advisory snapshots, not a guarantee of zero undiscovered vulnerabilities.
