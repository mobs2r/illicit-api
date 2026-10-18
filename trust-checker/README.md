# Trust checker

A self-contained Node service for Railway. One entrypoint is a cron job that reads linked Steam IDs, asks the enabled ban sources, and writes flags. The other is a password-protected desk where a human confirms, dismisses, or disputes those flags. Password login stays for now. A follow-up will sign the desk in with the Omerta session.

The desk never bans. A global ban stays a separate human act. Other communities' ban writeups are not stored and are not shown.

## What the database login can do

`TRUST_CHECKER_DATABASE_URL` logs in as `trust_checker`, the scraper. On the deployed core schema that role may `EXECUTE`:

```text
core.record_external_ban(
  p_steam_id64 text,
  p_source_key text,
  p_ban_type text,          -- vac | game | community | economy | sourcebans | other
  p_community text,
  p_reason text,            -- this service always passes null
  p_severity smallint,      -- 1..5, mapped from the checker category
  p_banned_at timestamptz,
  p_expires_at timestamptz,
  p_is_permanent boolean,
  p_link text,              -- this service always passes null
  p_external_ref text,
  p_raw jsonb               -- category, status, duration class; no free text
) returns bigint

core.mark_external_bans_removed(
  p_steam_id64 text,
  p_source_key text,
  p_seen_before timestamptz
) returns integer

core.compute_trust(p_illicit_id uuid) returns numeric
```

`TRUST_DESK_DATABASE_URL` logs in as `trust_desk`. That role reads cases, updates a pending row into a decision, and is the role `supabase/migrations/20261018171000_trust_cases.sql` grants `EXECUTE` on `core.review_trust` and `core.trust_reviewer_is_admin`. The desk does not call `core.appeal_trust`, so that function is not granted. Those functions have `EXECUTE` revoked from `public`, `anon`, `authenticated`, and `service_role`, and they run with `search_path = core, pg_temp`. The scraper is not granted either function. Mushrum `POST /v1/sharing/appeal` calls `core.appeal_trust_for_product`, which calls `core.appeal_trust`. Applying the migration revokes `core_api`'s execute grant on `appeal_trust` and refuses to continue unless that wrapper, when present, is `SECURITY DEFINER` and owned by the same role as `appeal_trust`. `core.review_trust` stays granted only to `trust_desk`. `core.review_trust(p_illicit_id uuid, p_reviewer uuid, p_status text, p_note text, p_override numeric, p_override_reason text, p_clear_override boolean default false)` records a human review (`cleared`, `confirmed`, `pending`, `none`). A null override leaves the stored override in place. `p_clear_override` clears it. The desk passes `TRUST_DESK_ADMIN_ID` as `p_reviewer`. That variable is required. The owner account to set is `b306bd00-43e4-46a2-a6b2-919b192f6145` (mobs2r). Startup calls `core.trust_reviewer_is_admin`. That function looks up the reviewer's Omerta product account id and calls `core.has_role('omerta', account id, 'admin')` with signature `(text, text, text)`, the same convention Mushrum uses. `has_role` treats an owner row as admin. A false result or an error is a denial. `is_staff` is used only when `core.has_role(text, text, text)` is missing, and that fallback raises a warning. The desk refuses to start when the check is false. `core.review_trust` raises `reviewer is not staff` for the same check. The checker never inserts an account. Disputed has no database status, so a granted call stores `pending` and prefixes the note. The desk still keeps disputed on the case row. Mushrum calls `core.appeal_trust` through its security-definer wrapper. The desk does not, so `trust_desk` is not granted `EXECUTE` on it. The desk's update grant is only `status`, `note`, and `audit`. A before-update trigger sets `updated_at` and rejects an audit value that is not the previous array plus new entries.

The job also reads:

```text
select illicit_id, external_id from core.external_ids where kind = 'steam'
select source_key, kind, display_name, base_url, reliability, enabled from core.ban_sources
```

Those grants already exist, and row security is on without a policy, so the selects return nothing until `supabase/migrations/20261018170000_trust_enable_reads.sql` is applied by the table owner. That migration refuses to insert source rows unless the `ban_sources.kind` check already allows `other` and `sourcebans`. It does not grant any function.

`supabase/migrations/20261018171000_trust_cases.sql` adds `core.trust_cases`, `core.trust_sessions`, `core.trust_cache`, and `core.trust_cursors`, and creates `trust_desk` if it is missing. Row security is on. The scraper can select and insert a pending case. Its insert grant is only `id`, `illicit_id`, `steam_id64`, `status`, `score`, `band`, `db_score`, `signals`, and `breakdown`. `note` and `audit` stay at their defaults. Its update grant is only `steam_id64`, `score`, `band`, `db_score`, `signals`, `breakdown`, and `updated_at`, and its update policy cannot change the status. The desk can select cases and move a pending row to confirmed, dismissed, or disputed. That update is granted only on `status`, `note`, and `audit`. There is no delete grant on cases. Session rows store a sha256 of the cookie id. Only the desk can insert and delete them, which is how logout invalidates a cookie on every replica. Cache and cursor rows belong to the scraper, so a run covers more than `TRUST_FETCH_LIMIT` accounts without a volume. Apply that migration as the core owner before the first desk or cron start, then set a password on `trust_desk`. Apply both files only with `supabase migration up` or `supabase db push`, or with `psql -1 -v ON_ERROR_STOP=1`, from an omerta-based checkout. These two files sort after `20261018160000`. Neither wraps its statements in `BEGIN`/`COMMIT`.

`core.compute_trust` uses the live `trust_weights` keys (`base`, `severity_points`, `half_life_days`, `band_trusted` 80 / `band_normal` 50 / `band_watch` 30). The checker does not overwrite those. If the login can `INSERT` into `core.trust_weights`, the job adds `checker_*` keys with `ON CONFLICT DO NOTHING`.

## Two scores

The stored score is whatever `core.compute_trust` returns. The desk score is computed here and is what opens a case:

- base 80
- ban weights: VAC 30, game 25, anticheat 20, admin cheating 18, economy 15, evasion 10, toxicity 8, minor 2
- duration: permanent 1, at least 30 days (or unknown) 0.7, at least 7 days 0.4, under 7 days 0.15
- source reliability: Steam 1, GOKZ 0.9, SteamHistory 0.7, the approved SourceBans hosts 0.6, anything else 0.3
- recency: linear from 1 to a floor of 0.2 over 365 days. A missing date uses the floor
- status: active 1, expired 0.5, overturned 0.1
- corroboration after the sum: 1.25 for two sources, 1.5 for three or more
- Steam account age: older than five years +8, younger than 30 days -10
- bands: trusted 70+, normal 50–69, watch 30–49, review below 30
- a flag a human has not confirmed counts at half weight. Dismissed flags drop out of the desk score. They stay in `core.external_bans` until the source stops listing them

A case opens for a new active VAC, game, anticheat, admin-cheating, or economy flag, or when the desk band falls into watch or review. The same flag does not open a second case. Confirming a flag does not ban anyone.

## Sources

Each source stays off until its flag is `1`. Order is Steam, SteamHistory, GOKZ, CommunityBanList, then SourceBans.

1. Steam `ISteamUser/GetPlayerBans/v1` in batches of 100, plus `GetPlayerSummaries/v2` for `timecreated`. Needs `STEAM_API_KEY` and an enabled `steam_api` row.
2. SteamHistory. A blank `STEAMHISTORY_API_KEY` skips with no request. The response shape is not confirmed (`src/sources/steamhistory.js`). URLs on `steamhistory.net` under `/api/` or `/search/` are refused. The site is not scraped.
3. GOKZ `GET https://kztimerglobal.com/api/v2/bans?steamid64={id}`. Needs an enabled `gokz` row.
4. CommunityBanList stays off. `/search/` on that host is refused. No default URL is called.
5. SourceBans HTML only for an enabled `core.ban_sources` row whose host is one of: `bans.houseofclimb.com`, `bans.snksrv.com`, `bans.blackwonder.tf`, `bans.panda-community.com`, `sb.looscommunity.com`, `bans.gmodgaming.com`. The lookup is `{base}/index.php?p=banlist&searchText={id}&Submit=Search&advSearch={id}&advType=steamid` for `STEAM_0:Y:Z`, `[U:1:N]`, and the 64-bit id. `lazypurple.com`, `bans.edan.gg`, `gamrs.co`, csiservers, Skial, and any host containing `vandam` are refused. A Cloudflare challenge stops that host for the run. Nothing tries to solve it.

Politeness: user agent `IllicitTrustChecker/0.1 (+TRUST_CHECKER_CONTACT)`, `robots.txt` cached 24 hours and obeyed, at most one request per five seconds per host, exponential backoff on 429 and 5xx, Steam responses cached 24 hours, other results cached 7 days. Fetches use a 15 second timeout, a 2 MB body cap, and `redirect: manual`. Each hop has to stay on HTTPS, on the host allowlist, and inside `robots.txt`. HTML lookups fail closed when `robots.txt` cannot be fetched. Official API hosts (`api.steampowered.com`, `kztimerglobal.com`) still run if that fetch fails, and they still stop when a fetched `robots.txt` disallows the path. The rotation cursor and the cache live in the database, so a later run continues past `TRUST_FETCH_LIMIT`.

## Environment

| Name | Required | Purpose |
| --- | --- | --- |
| `TRUST_CHECKER_DATABASE_URL` | job | `trust_checker` Postgres URL. Scraper only |
| `TRUST_DESK_DATABASE_URL` | desk | `trust_desk` Postgres URL. Cases, sessions, review, and appeal |
| `STEAM_API_KEY` | when Steam is on | Web API key, never logged |
| `STEAMHISTORY_API_KEY` | no | blank skips the source |
| `STEAMHISTORY_API_URL` | no | leave blank until the shape is known |
| `TRUST_CHECKER_CONTACT` | before any fetch | role address in the user agent |
| `TRUST_DB_CA_CERT` | job and desk | PEM of the database CA, or a path to that file. Required at startup. Every `ssl*` parameter in the URL is removed, and the pool always passes `ssl: { ca, rejectUnauthorized: true }` |
| `TRUST_TRUSTED_PROXY` | no | `1` on Railway. Then the client address is the rightmost `X-Forwarded-For` hop. Unset ignores `X-Real-IP` and `X-Forwarded-For` |
| `TRUST_ADMIN_HASH` | desk | bcrypt (`$2a$`/`$2b$`/`$2y$`) or argon2 (`$argon2`). Password check only. A later change will replace this with the Omerta session |
| `TRUST_SESSION_SECRET` | desk | random 32 bytes. Signs the session cookie. Not the password hash |
| `TRUST_DESK_ADMIN_ID` | desk | Required `core.accounts.illicit_id` recorded as `p_reviewer`. Set the owner, `b306bd00-43e4-46a2-a6b2-919b192f6145`. Startup exits when it is blank or that account is not an Omerta admin |
| `TRUST_SOURCE_STEAM` | no | `1` to enable |
| `TRUST_SOURCE_STEAMHISTORY` | no | `1` to enable |
| `TRUST_SOURCE_GOKZ` | no | `1` to enable |
| `TRUST_SOURCE_COMMUNITYBANLIST` | no | leave `0` until permission |
| `TRUST_CBL_API_URL` | no | leave blank |
| `TRUST_SOURCE_SOURCEBANS` | no | `1` to enable |
| `TRUST_CASE_WEBHOOK_URL` | no | receives `{ event, case_url, band }` only |
| `TRUST_ADMIN_PUBLIC_URL` | with the webhook | public origin of the desk, no trailing path |
| `TRUST_FETCH_LIMIT` | no | players per slow host per run, default 20. The cursor keeps going on the next run |
| `TRUST_STEAM_LIMIT` | no | Steam IDs per run, default 500 |
| `PORT` | desk | public listen port. Railway sets this. `/internal/*` is 404 here |
| `TRUST_COOKIE_SECURE` | no | `1` behind HTTPS outside production |
| `NODE_ENV` | no | `production` marks the session cookie Secure |

Generate the desk hash and the session secret from `trust-checker/`:

```bash
npm install
node -e "const {bcrypt}=require('hash-wasm');const c=require('crypto');bcrypt({password:process.argv[1],salt:c.randomBytes(16),costFactor:12,outputType:'encoded'}).then(h=>console.log(h))" 'a long passphrase'
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

The second command's value is `TRUST_SESSION_SECRET`. The cron does not need the hash or the session secret. The desk does not ingest cases; `/internal/*` on the public port is 404, and the cron inserts pending rows as `trust_checker`.

## Railway

Create two services from this repo. Set the root directory of both to `trust-checker`. Do not point them at the repository root; that root is the corporation site.

Cases, the fetch cache, and the rotation cursor are rows in Postgres. The cron and the desk do not share a disk and do not post a case file to each other. A pending case is inserted or refreshed. A confirmed, dismissed, or disputed row is left as it is. The cron writes those rows itself, so it does not call the desk and it does not need `TRUST_ADMIN_HASH`.

Cron service:

1. Config file `railway.cron.json`.
2. Start command `npm run job`. The process closes the database pool and exits. Railway skips the next run if this one is still alive.
3. Cron schedule `15 */6 * * *` (UTC, every six hours at minute 15). The minimum gap is five minutes.
4. Restart policy `NEVER`, already set in the config file.
5. No public domain.
6. Set `TRUST_DB_CA_CERT` to the Supabase database CA (PEM, or a file path).
7. Apply `supabase/migrations/20261018170000_trust_enable_reads.sql` and `supabase/migrations/20261018171000_trust_cases.sql` once, as the core schema owner, before the first run that should see linked Steam IDs. Use `supabase migration up` or `supabase db push`, or `psql -1 -v ON_ERROR_STOP=1`, from an omerta-based checkout.

Desk service:

1. Config file `railway.web.json`.
2. Start command `npm start`.
3. Health check `/healthz` on the public port.
4. Generate one public domain for `PORT` and set `TRUST_ADMIN_PUBLIC_URL` to it.
5. Set `TRUST_DESK_DATABASE_URL`, `TRUST_ADMIN_HASH`, `TRUST_SESSION_SECRET`, `TRUST_DESK_ADMIN_ID`, `TRUST_DB_CA_CERT`, `TRUST_TRUSTED_PROXY=1`, and `PORT` (Railway injects the public port). `/internal/*` answers 404. The cron inserts cases on its own connection.

`railway.cron.json` includes the cron schedule. A service that uses `railway.web.json` does not. If both services are left on the default `railway.json` lookup they will not find a file; set the config path explicitly on each service.

Optional webhook: `TRUST_CASE_WEBHOOK_URL` gets `{"event":"trust_case_queued","case_url":"https://<desk>/cases/<uuid>","band":"watch"}`. The case id is random. The body has no Steam ID.

## Local

```bash
cd trust-checker
npm install
npm test
npm run job    # cron entrypoint
npm start      # desk
```

`npm test` covers the parsers against saved HTML and JSON, robots rules, the per-host gap and backoff, the desk score, the database adapter's SQL, and the login / confirm flow.
