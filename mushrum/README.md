# Mushrum

Illicit ID trust service and the Mushrum Cloud advisory lookup API. Game-server operators can ask for a coarse trust projection. They do not get evidence, names, or a reason to ban automatically.

The product doc, operator-term placeholders, and privacy notes are in [`docs/mushrum-cloud.md`](../docs/mushrum-cloud.md). The schema is the migration [`supabase/migrations/20261018160000_mushrum_cloud.sql`](../supabase/migrations/20261018160000_mushrum_cloud.sql). The migration runner applies it. This service does not, and it does not run at boot.

```bash
npm install
npm test
npm start
```

`GET /health` is the process check. `POST /v1/cloud/lookup` is the operator API. Operators sign each request with an Ed25519 key; the service stores the public key only. Lookup requires the scopes `id:read` and `trust:read`. `GET` and `PUT /v1/sharing` are the sister-service consent API. Sharing stays off unless `MUSHRUM_CLOUD_DEFAULT_SHARE` is explicitly on. `/dash` shows trust counts only. `/admin` is the Omerta-admin console for public keys, quotas, lookup audit, appeals, and opt-out disputes. It asks `mushrum.console_role` (security definer, owned by postgres, empty `search_path`) for an owner or admin row on an active account whose product is NULL or `mushrum`. The console connects as `mushrum_reader`, which cannot read `core.account_roles` or execute `mushrum.console_role` directly. A missing table or a read error denies the console and is logged. A normal denial stays closed. The console does not call `core.has_role` and does not read the staff flag.

## Railway

Use a new service whose root directory is `mushrum`.

- Dockerfile build, start `node src/server.js`, health check `/health`.
- Set `PORT`, `MUSHRUM_DATABASE_URL` (`mushrum_ingest`), `MUSHRUM_READER_DATABASE_URL` (`mushrum_reader`), `MUSHRUM_DASH_ADMIN_HASH`, `MUSHRUM_CLOUD_DEFAULT_SHARE=0`, `MUSHRUM_AUDIT_PEPPER`, `MUSHRUM_CONSOLE_TICKET_SECRET`, and the seven `MUSHRUM_CONSENT_SECRET_*` values. Names are in `.env.example`. Remote Postgres uses the vendored Supabase CA with hostname verification. `MUSHRUM_DB_CA` overrides that file.
- Apply `supabase/migrations/20261018160000_mushrum_cloud.sql` with `psql -1 -v ON_ERROR_STOP=1 -f` after `20261018153000` and before `20261018170000` / `20261018171000`. Do not paste it into the SQL editor, and do not boot a process that executes it. `MUSHRUM_AUDIT_PEPPER` and `MUSHRUM_CONSOLE_TICKET_SECRET` must be at least 32 bytes.
- Nightly `rollup_day` runs in-process at 02:15 UTC. For a separate cron service, set `MUSHRUM_INLINE_CRON=0` on the web service and schedule `npm run cron` at `15 2 * * *`.

Copy `.env.example` to `.env` for local runs. Never commit real secrets.
