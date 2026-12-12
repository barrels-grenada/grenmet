# AGENTS.md — tests/kit (shared Playwright kit)

The shared Playwright kit for the end-to-end testing strategy (#1259, #3065). Plain TypeScript, not a workspace package: apps and
`tests/staging` import it by relative path, so it adds no lockfile importer.
Use `@playwright/test` from the catalog only; no new dependency.

- Sign in through the API in a `setup` project (`defineSignInSetup`), never through the page, except in the dedicated sign-in and two-step specs.
- One account per worker, by `parallelIndex` (`accountForWorker`); a config sets `workers` to the pool size.
- Every authenticator code comes from `claimTotp`; never call `totpCode` for a sign-in.
- Unique names, emails and slugs come from the `data` fixture.
- The kit reads the environment only in `env.ts`; other files take it as an argument so `scripts/guardrails/e2e-kit.test.mjs` can test them. Files that node loads in that test (`totp`, `accounts`, `data`, `storage-state`) must not import a sibling at run time.
- Read emailed codes with the `mailbox` fixture (`mailbox.ts`, Mailpit in the CI and local stack only; it refuses a non-local address). Never point a test at staging or production mail.
- Never print a password, session token or TOTP secret.

Guide: `docs/web/development.md`, "The shared Playwright kit".
