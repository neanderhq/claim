# Security

Report vulnerabilities privately using this repository's **Security → Report a vulnerability** form. Include the affected revision and reproduction steps without workspace data, passwords, tokens or provider credentials. The maintained branch is `main`.

Read-only public CI runs application tests, complete dependency audits, dependency review and actual production-image vulnerability/secret scanning. Extended CodeQL and weekly Dependabot updates complement those checks. A clean scan is evidence for the scanned revision and advisory database, not a guarantee that no vulnerabilities exist.

Preserve server-side company/role authorization, company foreign keys, mutation Origin checks, invitation expiry, session ownership and password-reset revocation. Sample initialization must stay explicit, fictional and repeatable without replacing user edits or password hashes. Never introduce fixed production demo passwords or expose generated runtime secrets to the browser.

The private Neander publisher independently verifies and scans releases, and rescans registered image digests daily. A source fix reaches a user's app only after its normal republish. Email credentials and external scheduler configuration belong to the application owner, never source control.
