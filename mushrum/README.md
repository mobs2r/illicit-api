# Mushrum

Illicit ID trust service and the Mushrum Cloud advisory lookup API. Game-server operators can ask for a coarse trust projection. They do not get evidence, names, or a reason to ban automatically.

The product doc, operator-term placeholders, and privacy notes are in [`docs/mushrum-cloud.md`](../docs/mushrum-cloud.md). The schema is the migration [`supabase/migrations/20261018160000_mushrum_cloud.sql`](../supabase/migrations/20261018160000_mushrum_cloud.sql). The migration runner applies it. This service does not, and it does not run at boot.

```bash
npm install
npm test
npm start
```

`GET /health` is the process check. `POST /v1/cloud/lookup` is the operator API. `GET` and `PUT /v1/sharing` are the sister-service consent API. `/dash` shows trust counts only. `/admin` is the Omerta-admin console for keys, quotas, lookup audit, appeals, and opt-out disputes. It is gated on `core.has_role('omerta', <omerta account id>, 'admin')` with signature `(text, text, text)`. `ILLICIT_OWNER_IDS` is consulted only when that function is missing or raises. A normal denial stays closed, and this service does not read `is_staff`.

## Railway

Use a new service whose root directory is `mushrum`.

- Dockerfile build, start `node src/server.js`, health check `/health`.
- Set `PORT`, `MUSHRUM_DATABASE_URL` (`mushrum_ingest`), `MUSHRUM_READER_DATABASE_URL` (`mushrum_reader`), `MUSHRUM_DASH_ADMIN_HASH`, `MUSHRUM_CLOUD_DEFAULT_SHARE=0`, `MUSHRUM_AUDIT_PEPPER`, `ILLICIT_OWNER_IDS`, `MUSHRUM_CONSOLE_TICKET_SECRET`, and the seven `MUSHRUM_CONSENT_SECRET_*` values. Names are in `.env.example`.
- Apply `supabase/migrations/20261018160000_mushrum_cloud.sql` with the migration runner before relying on lookups. Do not paste it into the SQL editor as a one-off script, and do not boot a process that executes it.
- Nightly `rollup_day` runs in-process at 02:15 UTC. For a separate cron service, set `MUSHRUM_INLINE_CRON=0` on the web service and schedule `npm run cron` at `15 2 * * *`.

Copy `.env.example` to `.env` for local runs. Never commit real secrets.
