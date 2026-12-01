# Development guidance

- Read README.md for the pinned runtime, setup and check commands.
- Use feature branches and PRs. Keep required CI and branch protections intact; do not add automatic review assignments or required approvals.
- Run `pnpm verify` and relevant production checks for code changes.
- Before Next.js changes, read the installed `node_modules/next/dist/docs/` guide.
- Keep secrets in ignored local environment files, never in source or logs.
- Update `.neander/compose.yaml` with any new runtime requirements; keep migrations
  explicit and use isolated test data when persistence is added.
- Publish approved source through Neander without bypassing protected-main rules.
- This repository is a public MIT application template. Keep app CI read-only and private publisher tooling outside it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
