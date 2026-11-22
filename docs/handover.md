# Claim handover

Use Node 24.22.3 and pnpm 11.18.0 from `mise.toml`. Install with `pnpm install --frozen-lockfile`, run `pnpm seed` only for an isolated local test company, and start with `pnpm dev`.

Provider environment values belong in ignored `.env.local`:

- `CLAIM_DB_PATH` and `CLAIM_STORAGE_PATH` select persistent data locations.
- `CLAIM_OCR_URL` enables the OCR HTTP adapter. Without it, OCR jobs are visibly blocked and manual review remains available.
- `CLAIM_SMTP_URL` enables the email HTTP adapter. Without it, reset/invitation/reminder jobs are visibly blocked.

The app does not move money, use live FX, or silently mark exports as paid. The repository is private. Neander import, provider credentials, hosted database durability, and published preview still require the client workspace connection and maintainer review.
