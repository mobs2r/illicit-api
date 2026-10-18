# Mushrum

Illicit ID trust service and the Mushrum Cloud advisory lookup API. Game-server operators can ask for a coarse trust projection. They do not get evidence, names, or a reason to ban automatically.

The product doc, operator-term placeholders, and privacy notes are in [`docs/mushrum-cloud.md`](../docs/mushrum-cloud.md). The SQL to apply by hand is [`sql/mushrum-cloud.sql`](sql/mushrum-cloud.sql). Do not apply it from this process.

```bash
npm install
npm test
npm start
```

`GET /health` is the process check. `POST /v1/cloud/lookup` is the operator API. `GET` and `PUT /v1/sharing` are the sister-service consent API. `/dash` shows trust counts only. `/admin` is the Omerta-admin console for keys, quotas, lookup audit, appeals, and opt-out disputes. It is gated on `core.has_role('omerta', <omerta account id>, 'admin')`, with `core.accounts.is_staff` until that function exists. The owner account `b306bd00-43e4-46a2-a6b2-919b192f6145` has every console action.

## Railway

Use a new service whose root directory is `mushrum`.

- Dockerfile build, start `node src/server.js`, health check `/health`.
- Set `PORT`, `MUSHRUM_DATABASE_URL` (`mushrum_ingest`), `MUSHRUM_READER_DATABASE_URL` (`mushrum_reader`), `MUSHRUM_DASH_ADMIN_HASH`, `MUSHRUM_CLOUD_DEFAULT_SHARE=0`, `MUSHRUM_AUDIT_PEPPER`, and the seven `MUSHRUM_CONSENT_SECRET_*` values. Names are in `.env.example`.
- Apply `sql/mushrum-cloud.sql` in the Supabase SQL editor before relying on lookups.
- Nightly `rollup_day` runs in-process at 02:15 UTC. For a separate cron service, set `MUSHRUM_INLINE_CRON=0` on the web service and schedule `npm run cron` at `15 2 * * *`.

Copy `.env.example` to `.env` for local runs. Never commit real secrets.
