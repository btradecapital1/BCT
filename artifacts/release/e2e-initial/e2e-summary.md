# Initial Isolated E2E Run

- Start: `2026-12-20T10:41:28Z`
- End: `2026-12-20T10:42:05Z`
- Exact command: `node tests/e2e/run-isolated.mjs --twelve-data-mock`
- Environment: disposable Docker PostgreSQL database on loopback, database name ending in `_e2e`, Twelve Data mock enabled
- Exit code: `1`
- Result: setup/build failure before Playwright tests started
- Original console evidence: `e2e-console.log`

## Safety Gate

The isolated runner enforces:

- loopback-only PostgreSQL
- database name ending in `_e2e`
- matching database and direct URLs
- disposable Docker container removal
- fixture cleanup through `globalTeardown`
- mock or disabled external provider activity

Docker reported server version `24.0.9-2`.

## Run Outcome

All 90 Prisma migrations applied successfully to the disposable database, and Prisma Client generation succeeded. The isolated production Next.js build was terminated by `SIGTERM` in the build worker. Playwright did not start, so no application or test assertions failed in this run.
