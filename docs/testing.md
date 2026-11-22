# Verification coverage

| Check | What it establishes |
| --- | --- |
| TypeScript and ESLint | Framework code/type/style checks |
| Health unit test | Public JSON health contract without credentials |
| Claim domain tests | Money rounding, explicit FX conversion, permissions, lifecycle guards, duplicate keys and CSV formula escaping |
| API boundary tests | Role-gated export and demo-mode persistence behavior (when exercised) |
| PostgreSQL migration/integration | `db/migrate.ts` and SQL schema; requires an isolated `DATABASE_URL` and is blocked when no service is available |
| Repository operator tests | Private creation payload; required checks/reviews; publication rejection for changed SHA, absent acceptance or a newer failed CI attempt |
| Production image test | Real Docker build, non-root entrypoint literal values, HTTP health/404/static assets, rendered shell and container restart |

The current branch adds product rules and a deterministic preview, but does not claim authentication, database availability, OCR, uploads, email, jobs, backup/recovery, provider access or production hosting. Demo data is used only when `DATABASE_URL` is absent. A configured but unreachable database is surfaced as an error.

CI uses Linux/amd64 GitHub-hosted runners and read-only repository permissions. Local container tests prove local behavior; they do not prove managed Neander database/hosting, real email or OCR providers.
