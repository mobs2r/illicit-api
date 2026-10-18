# Mushrum Cloud

Mushrum is the Illicit ID trust service. Mushrum Cloud is the paid lookup operators can call for a player they already know by SteamID64. The result is a coarse trust projection for a person to review. It is not an automatic ban, and it is not a dump of how that trust was computed.

The default is opt-in. `MUSHRUM_CLOUD_DEFAULT_SHARE` is the only switch. Leave it at `0` until counsel finishes the legal review. A stored `false` always wins over the default, and it applies to the next lookup.

## What an operator receives

`POST /v1/cloud/lookup` with `{ "steamId64": "7656119..." }`. The operator signs the request with an Ed25519 private key that never leaves their server. Headers:

| Header | Value |
| --- | --- |
| `x-mushrum-key-id` | Public key id registered in the console |
| `x-mushrum-ts` | Unix time in seconds |
| `x-mushrum-nonce` | 8 to 128 chars, `[A-Za-z0-9_-]` |
| `x-mushrum-signature` | base64url Ed25519 signature |

The signed string is `METHOD\npath\ncanonical-query\nts\nnonce\nhex(sha256(raw body))`, optionally followed by `\nkey_id`. Method is uppercase. The path is the raw percent-encoded path with no query and no decoding. The query is decoded, sorted by key then value, and re-encoded. An empty body hashes as empty. A signature without the key id still verifies. When the seventh line is present it must be the `x-mushrum-key-id` header. The timestamp must be within 60 seconds. A nonce can be used once across every key; the database keeps it for 300 seconds, including across replicas. A bad signature or a reused nonce is `401`. A key without both `id:read` and `trust:read` is `403` `{"error":"missing_scope"}`. `coins:read` is not a Mushrum scope and cannot be registered. Registering a public key that is already stored under another key id is rejected.

Shared, active player:

```json
{
  "advisory": "Trust shown here is advisory. Use it for human review. It is not an automatic ban.",
  "result": "data",
  "trust": {
    "band": "watch",
    "scoreBucket": "20-39",
    "reviewStatus": "pending",
    "hasActiveGlobalBan": false
  }
}
```

`band` is one of `trusted`, `normal`, `watch`, `review`. `scoreBucket` is the effective score (override included) in `0-19`, `20-39`, `40-59`, `60-79`, or `80-100`. `reviewStatus` is `none`, `pending`, `cleared`, or `confirmed`. Those four fields are the whole trust object.

Unknown players and players who are not shared get the same body, with HTTP 200:

```json
{
  "advisory": "Trust shown here is advisory. Use it for human review. It is not an automatic ban.",
  "result": "no_data"
}
```

There is no field for why. Do not add one. A different status code, a timing side channel, or a quota exception for one of those cases would tell an operator who opted out. Every accepted lookup consumes quota, including `no_data`.

The response never includes the numeric score, ban reasons, evidence, names, IP addresses, linked accounts, or which Illicit products the person uses.

## What a lookup is allowed to do in the database

Lookups call `core.cloud_lookup`, which calls `core.find_account('steam', steamId64)`, `core.effective_trust`, and `core.is_globally_banned` (through `core.cloud_public_trust`). `find_account` only reads `core.external_ids` and `core.product_accounts`. It must never call `resolve_account`, because that function inserts `core.accounts`.

Each lookup appends one `core.audit` row: product `mushrum`, action `cloud_lookup`, and a detail object with `key_id`, `outcome` (`data` or `no_data`), and `subject` (HMAC-SHA256 of the SteamID64 under `MUSHRUM_AUDIT_PEPPER`). The steam id itself is not written into the audit row. For `no_data`, `target_id` is null even when an Illicit ID exists, so the audit log does not reveal an opt-out either.

`mushrum_reader` is the only application role. It can execute the functions below and cannot select the core tables, the operator public-key table, or `core.cloud_public_trust` (that function stays owner-only so the exact score does not leave Postgres).

## Operator console

`/admin` is the Omerta admin console. It issues, revokes, and rotates operator keys, sets per-key rate limits and quotas, lists Cloud lookup audit rows, and handles trust appeals and opt-out disputes.

The console session is `mushrum_reader`. That role has no privilege on `core.account_roles`, and the table policy matches no rows for anyone except the owner, so a direct read returns nothing. The check is `mushrum.console_role(illicit_id)`, a security-definer function owned by `postgres` with `search_path` set to empty and every reference schema-qualified. It returns `owner`, `admin`, or null for an active account whose role product is NULL or `mushrum`. An Omerta-only role does not open this console. The owner row with a null product still does. `mushrum_reader` cannot execute `mushrum.console_role`; only `core.mushrum_console_admin` calls it. The console does not call `core.has_role`. That function treats the staff flag as admin, so a staff flag alone does not open this console. There is no owner-id list. The migration refuses to apply when `core.account_roles` is missing. If that table is missing later, or the read raises, the console denies the request and logs `roles_missing` or `roles_error`. A normal denial, including a null role, is not logged. Break-glass access is a postgres insert into `core.account_roles`.

Omerta opens the console. `GET /v1/admin/access` with the Omerta consent token returns `{ "allowed": true }` or `{ "allowed": false }` and nothing else. `POST /v1/admin/session` with `{ "productAccountId" }` stores a single-use ticket and returns it. The ticket expires in 60 seconds, is bound to that Omerta account, and is signed with `MUSHRUM_CONSOLE_TICKET_SECRET` (at least 32 bytes; a shorter value is treated as unset and the console returns 503). The browser posts it to `/admin/session`, which consumes the stored `jti`, sets an HttpOnly cookie signed with the same secret, and writes an `admin_session` audit row. A second product's consent token cannot mint a ticket. Reusing a ticket, presenting it for a different account, or signing it with a consent secret fails. `/admin`, `/admin/*`, and `/v1/admin/*` share a 60/minute limiter. A signed-in admin is keyed by account. An unauthenticated call is keyed by client IP, including a `/v1/admin` request that sends `productAccountId` before a consent token is accepted. `GET /v1/admin/access` and `POST /v1/admin/session` apply the account bucket only after the consent token checks, so one shared egress address does not lock every signed-in caller. The process trusts one proxy hop.

Every mutation calls `core.mushrum_require_admin` inside Postgres and then `core.audit`. The action names are `operator_create`, `operator_status`, `key_issue`, `key_revoke`, `key_rotate`, `quota_set`, `appeal_resolve`, `sharing_dispute`, and `dispute_resolve`. The Omerta account id string is not stored in the detail. The actor is the admin's Illicit ID.

Accepting an appeal calls `core.review_trust` with named arguments (`p_illicit_id`, `p_reviewer`, `p_status`, `p_note`, `p_override`, `p_override_reason`). `p_reviewer` is the console admin's Illicit ID from `mushrum_require_admin`, not the player's id and not a SteamID. The call passes the `override_score` and `override_reason` just read from the open `core.trust_scores` row under `FOR UPDATE`. The live 6-argument function writes `p_override` on every call, so a null argument would clear a manual override; the stored values keep it on that function and on #182's later function. `p_clear_override` is not passed. Rejecting an appeal leaves the trust result unchanged. Neither decision is an automatic ban. `reviewStatus` is passed through as `none`, `pending`, `cleared`, or `confirmed`. Any other value is dropped, not mapped. If `review_trust` refuses the caller, the appeal stays unresolved.

Upholding an opt-out dispute writes `core.sharing_prefs.mushrum_cloud = false` and a history row in the same transaction. The next lookup returns `no_data`. Players open a dispute with `POST /v1/sharing/dispute`. An admin can also open one by Illicit ID. Opening a dispute does not create `core.accounts`.

The console does not generate private keys, show public-key bytes, numeric scores, ban evidence, names, IP addresses, linked accounts, or which products a person uses. Lookup audit rows show the key id, `data` or `no_data`, and the subject HMAC already stored by `core.cloud_lookup`. Appeal and dispute notes are visible here because an admin has to read them. They are not added to the operator response.

Console tickets and the console session cookie are signed with `MUSHRUM_CONSOLE_TICKET_SECRET`. That value is not a consent secret. `MUSHRUM_CONSENT_SECRET_OMERTA` only authenticates Omerta's server-to-server calls.

## Operator keys

Keys are scoped, revocable, and rate limited. `mushrum.operator_keys` stores `key_id`, the 32-byte Ed25519 `public_key`, `scopes`, and `status` (`active` or `revoked`). There is no secret at rest. The console registers a public key the operator pastes in. It does not generate a private key and it does not show one. Rotating a key revokes the old key id and stores a new public key. Quota counters stay on the operator through the new key's own period.

Allowed scopes are `id:read` and `trust:read`. Lookup requires both. `coins:read` is rejected at registration.

The console is the normal way to register a key. The manual SQL below is the break-glass path after the migration has been applied. Use an organization slug, not a person's name. `REPLACE_PUBLIC_KEY_HEX` is 64 hex characters (32 bytes).

```sql
insert into mushrum.operators (slug) values ('example-host');
insert into mushrum.operator_keys (
  key_id, operator_id, public_key, scopes, status, rate_limit_per_min, quota_limit, quota_period
)
select 'REPLACE_KEY_ID', operator_id, decode('REPLACE_PUBLIC_KEY_HEX', 'hex'),
       array['id:read', 'trust:read'], 'active', 60, 1000, 'day'
from mushrum.operators where slug = 'example-host';
```

Revoke with `update mushrum.operator_keys set status = 'revoked' where key_id = '...'`. Suspend the whole operator with `status = 'suspended'`. A revoked or suspended key gets the same `unauthorized` response as a bad signature.

The in-process limiter uses `rate_limit_per_min` on the key. The quota is `quota_limit` per `quota_period` (`day` or `month`) and is enforced in `mushrum.consume_operator_quota`. Replay protection is `mushrum.operator_nonces`, which is shared by every replica. The per-process rate limit is still per replica.

A tiny client lives at `mushrum/client/cloud.js` (`createCloudClient({ baseUrl, keyId, privateKey })`). `privateKey` is the 32-byte seed the operator holds.

## Consent for Illicit products

Omerta, Atlantis, Cod City, gKnuckle, Chaster Strike (`cs2`), Vandambash, and Vandamebash call Mushrum with their own secret:

`Authorization: Bearer cs_<product>.<secret>`

| Method | Path | Body / query |
| --- | --- | --- |
| GET | `/v1/sharing` | `productAccountId` |
| PUT | `/v1/sharing` | `{ productAccountId, mushrumCloud }` |
| GET | `/v1/sharing/operator-view` | `productAccountId` |
| POST | `/v1/sharing/appeal` | `{ productAccountId, note }` |
| POST | `/v1/sharing/dispute` | `{ productAccountId, note }` |

`productAccountId` is that product's own account id. Mushrum resolves it with `core.find_account(product, productAccountId)` and does not create an Illicit ID if none is linked. PUT and appeal return `not_linked` in that case.

Consent calls are limited three ways, all in memory on each replica. A product is capped at 1200 requests a minute. Each product account is capped at 30 a minute. `PUT` with `mushrumCloud: false` uses a separate 120-a-minute bucket for that account, so a burst of reads cannot block an opt-out. The product cap still applies to opt-out.

`core.sharing_prefs` stores the explicit choice: `illicit_id`, `mushrum_cloud`, `updated_at`, `source_product`. Every change appends `core.sharing_pref_history`. A missing row means "use `MUSHRUM_CLOUD_DEFAULT_SHARE`". Setting `mushrum_cloud` to false takes effect on the next lookup; there is no cache.

`GET /v1/sharing` is the self-service view: the person's own switch, plus `operatorView`, which is the same object an operator would receive right now. `GET /v1/sharing/operator-view` returns only that object.

`POST /v1/sharing/appeal` calls `core.appeal_trust` through `core.appeal_trust_for_product`. The note is stored by the existing appeal function. It is not copied into the audit detail. An appeal does not itself clear or confirm trust.

`mushrum/client/cloud.js` exports `createConsentClient` for these calls.

## Trust counts

The private `/dash` shows rolled-up counts only: flagged, pending, cleared, and confirmed per product code, from `mushrum.daily_trust_stats`. It does not list players. The password is checked against `MUSHRUM_DASH_ADMIN_HASH` (argon2id or bcrypt).

The nightly job calls `mushrum.rollup_day` for yesterday and today so those counts stay current. It does not accept gameplay events. `POST /v1/events` is not a route.

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port. Railway sets this. |
| `MUSHRUM_DATABASE_URL` | `mushrum_ingest` connection. Nightly `rollup_day` only. |
| `MUSHRUM_READER_DATABASE_URL` | `mushrum_reader` connection. Cloud API, consent, and dash counts. |
| `MUSHRUM_DASH_ADMIN_HASH` | argon2id or bcrypt hash of the dash password. |
| `MUSHRUM_CLOUD_DEFAULT_SHARE` | `0` (default, opt-in) or `1` after legal review. |
| `MUSHRUM_AUDIT_PEPPER` | HMAC key for audit subject hashes. Required for lookups. Shorter than 32 bytes is treated as unset, and lookups return 503. |
| `MUSHRUM_DB_CA` | Optional path to the Postgres CA. Unset uses the vendored Supabase root (`certs/prod-ca-2021.crt`). Remote pools verify the certificate and the hostname. |
| `MUSHRUM_CONSOLE_TICKET_SECRET` | Signs console tickets and the console session cookie. Separate from every consent secret. Shorter than 32 bytes is treated as unset, and the console returns 503. |
| `MUSHRUM_CONSENT_SECRET_OMERTA` | Omerta server-to-server secret. |
| `MUSHRUM_CONSENT_SECRET_ATLANTIS` | Atlantis secret. |
| `MUSHRUM_CONSENT_SECRET_CODCITY` | Cod City secret. |
| `MUSHRUM_CONSENT_SECRET_GKNUCKLE` | gKnuckle secret. |
| `MUSHRUM_CONSENT_SECRET_CS2` | Chaster Strike secret. |
| `MUSHRUM_CONSENT_SECRET_VANDAMBASH` | Vandambash secret. |
| `MUSHRUM_CONSENT_SECRET_VANDAMEBASH` | Vandamebash secret. |
| `MUSHRUM_INLINE_CRON` | `1` (default) runs the rollup inside the web process. Set `0` when a cron service runs `npm run cron`. |

Omerta itself also needs `MUSHRUM_BASE_URL` and `MUSHRUM_CONSENT_SECRET` (the same value as `MUSHRUM_CONSENT_SECRET_OMERTA`) so the privacy toggle can call this service.

`GET /health` only checks that the process is up. It does not read the database and it does not echo configuration.

## SQL to apply

The schema lives at `supabase/migrations/20261018160000_mushrum_cloud.sql`. Apply order, by filename timestamp:

1. `20261018153000_core_account_roles.sql` (#188) creates `core.account_roles`.
2. `20261018160000_mushrum_cloud.sql` (this file).
3. `20261018170000_trust_enable_reads.sql` and `20261018171000_trust_cases.sql` (#182).

Production migrations are applied from the `omerta` line. This file stays on the Mushrum service branch; it is not copied into the Omerta pull request and Omerta does not run it at boot. Apply it with:

```bash
psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018160000_mushrum_cloud.sql
```

CI installs PostgreSQL and applies that same command to a scratch database (`mushrum/test/migration-apply.test.js`). A text scan of the file is not the parse check.

`psql -1` is the transaction. The file sets `lock_timeout` to 3 seconds and `statement_timeout` to 60 seconds and does not wrap itself in `BEGIN` or `COMMIT`. Do not paste it into the SQL editor as a hand-run script. This pull request does not apply it. The Mushrum process does not execute it. `GET /health` does not touch the database.

The script creates `core.sharing_prefs`, `core.sharing_pref_history`, `core.sharing_disputes`, `mushrum.operators`, `mushrum.operator_keys`, `mushrum.operator_nonces`, `mushrum.operator_quota`, and `mushrum.console_tickets`; the functions listed above, including `core.find_account`, `core.mushrum_console_admin`, and the admin key, appeal, and dispute functions; row level security with no policies; and execute grants for `mushrum_reader`. `mushrum.purge_expired` is granted to `mushrum_ingest` and not to `mushrum_reader`. `mushrum.console_role` is not granted to `mushrum_reader`. `core.mushrum_require_admin` and `core.cloud_public_trust` are not granted. Table privileges for `anon`, `authenticated`, `service_role`, `mushrum_reader`, and `mushrum_ingest` are revoked. Every function this file creates, admin and not, is revoked from `anon`, `authenticated`, and `service_role` when those roles exist. Readers reach rows only through the security-definer functions, which pin `search_path`. Function and table owners are set to `postgres`, including `core.appeal_trust` when it already exists, so a later migration can compare owners. The nightly job calls `mushrum.purge_expired`, which deletes nonces older than 300 seconds and console tickets expired for more than a day. A purge error is logged and does not cause the rollup to run again.

`mushrum_reader` and `mushrum_ingest` already exist. The script does not create login passwords. Create those in the Supabase role settings and put the URLs in the env vars above. Do not use the `postgres` superuser for the Railway service.

## Railway

Create a new service in the existing project. Do not reuse the Omerta or Atlantis start command.

1. Root directory: `mushrum`.
2. Builder: Dockerfile (`mushrum/Dockerfile`, Node 22).
3. Start command: `node src/server.js` (or `npm start`).
4. Health check path: `/health`.
5. Set the env vars in the table above. `MUSHRUM_CLOUD_DEFAULT_SHARE=0`. Set `MUSHRUM_CONSOLE_TICKET_SECRET` to a value that is not any consent secret.
6. Apply the migration with the migration runner before the first real lookup. The process will boot without it; lookups then return 503. Boot does not run the migration.
7. Nightly rollup, pick one:
   - Leave `MUSHRUM_INLINE_CRON` unset so the web process runs `rollup_day` at 02:15 UTC.
   - Or add a second service from the same repo and root directory, start command `npm run cron`, cron schedule `15 2 * * *`, and set `MUSHRUM_INLINE_CRON=0` on the web service. The cron process should exit after printing the days it rolled up.

Do not deploy from this draft.

## Operator terms (placeholder)

These paragraphs are not a contract. Alyx still has to review them before any operator is billed or before the default is flipped to shared. Do not present them as finished terms.

1. **Parties.** Placeholder for the operator's legal name and Illicit Corporation.
2. **Fees.** Placeholder for price, billing period, and what happens when a quota runs out. Lookups that return `no_data` are still lookups.
3. **License.** A limited, revocable right to query advisory trust for players who interact with the operator's own game servers.
4. **Prohibited.** Using the response as an automatic ban. Reselling it. Trying to tell opted-out players from unknown players. Combining it with other data to re-identify someone. Holding a copy longer than the placeholder retention period.
5. **No warranty.** The band and the score bucket are for human review. They can be wrong, stale, or appealed.
6. **Keys.** Illicit can revoke a key or suspend an operator without notice when the terms are broken. The operator stores the secret as a server credential, not in a game client.
7. **Data processing addendum.** Placeholder for counsel.
8. **Liability cap.** Placeholder for counsel.
9. **Governing law.** Placeholder for counsel.

## Privacy notes

- Sharing is opt-in until `MUSHRUM_CLOUD_DEFAULT_SHARE` is changed after legal review. One stored `false` beats that default immediately.
- The Cloud API and the "what operators can see" view use the same projection. The self-service view can also show the person's own switch, because they already know it.
- Mushrum does not read or store client IPs. `trustProxy` is off.
- Operator authentication compares `sha256(secret)` in constant time. The secret is not stored.
- Audit rows store an HMAC of the SteamID64, not the SteamID64. Database logs can still capture the function argument. Keep statement logging off for `core.cloud_lookup`, or accept that the parameter exists in memory for the query.
- A lookup that finds nobody and a lookup that finds someone who is not shared return the same JSON and the same status code. Both paths read the same projection before choosing `no_data`, and both write the same audit shape. Do not add a distinct error, header, or quota rule for opt-out.
- Appeals and preference changes are append-only history plus the existing `core.appeal_trust` note. The appeal note is not copied into `core.audit`. An admin reads it in the console, then the decision is audited without the note.
- Upholding an opt-out dispute forces sharing off immediately. The lookup response stays `no_data`, so the dispute itself is not visible to operators.
- The dash shows product codes and counts. It does not show player names or ids. The console is a separate Omerta-admin session, not the dash password.
- Sister services authenticate with their own secret. An Omerta token cannot change an Atlantis preference, and it cannot call the operator lookup.
