# Claim acceptance evidence

Generated locally with `mise exec -- node scripts/evidence.mjs` on 2026-11-22.

- Synthetic dataset: 2 companies, 400 users, 400 claims (200 per company).
- Insert timing: see `acceptance-run.json`.
- Scoped reads returned 200 claims per company using explicit `company_id` predicates.
- Backup/restore preserved the receipt bytes and SHA-256 digest.
- An optimistic version race accepted the first update and rejected the stale replay (`changes=1` then `changes=0`).

The run is an isolated evidence database under `.data/evidence`; it is not production or demo application data.
