# Development workflow

## Local setup

1. Install Node.js 18 or newer and PostgreSQL.
2. Run `npm ci`, then `corepack pnpm install --frozen-lockfile` inside `services/cs2-demo-resolver` (its tests run in `npm test` and need `unbzip2-stream`).
3. Copy `.env.example` to `.env` and replace the placeholder values.
4. Run `npm run doctor` to catch common setup problems without exposing secret values.
5. Run `npm run dev` for automatic restarts while editing the server.

## Useful commands

- `npm run dev` — start the API with Node's file watcher.
- `npm run doctor` — check the local runtime, required files, and environment setup.
- `npm run doctor:strict` — treat missing local environment values as errors.
- `npm run check:quick` — syntax and repository sanity checks.
- `npm test` — run the complete project check lane.
- `npm run check:postgres` — detect unsafe PostgreSQL parameter reuse.

Run `npm run check:quick` during development and `npm test` before opening a pull request.

## Local SQL changes

Put every SQL prompt or one-off development statement in `support/continued-dev.sql` (or a root-level `continued-dev.sql`). These files are intentionally ignored by Git and must never be committed.

Reusable, reviewed schema changes belong in `support/start-up.sql`. Before moving SQL there, make it idempotent, verify it on a disposable database, and remove secrets or production identifiers.

## Large-file care

`server.js` and `index.html` are intentionally large. Keep edits narrowly scoped, avoid whole-file formatting, and inspect the diff for unrelated line-ending or whitespace churn.

Do not put credentials in source, fixtures, logs, issue text, or pull-request descriptions. `.env.example` should contain names and safe placeholders only.
