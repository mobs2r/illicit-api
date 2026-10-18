# Trust checker

A self-contained Node service for Railway. One entrypoint is a cron job that reads linked Steam IDs, asks the enabled ban sources, and writes flags. The other is a password-protected desk where a human confirms, dismisses, or disputes those flags.

The desk never bans. A global ban stays a separate human act. Other communities' ban writeups are not stored and are not shown.

## What the database login can do

`TRUST_CHECKER_DATABASE_URL` must log in as `trust_checker`. On the deployed core schema that role may `EXECUTE` only:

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

`core.review_trust(p_illicit_id uuid, p_reviewer uuid, p_status text, p_note text, p_override numeric, p_override_reason text)` exists for a human review status (`cleared`, `confirmed`, `pending`, `none`). It is not granted to `trust_checker`. The desk calls it only when `has_function_privilege` says the login may. Disputed is kept on the desk; the database has no disputed status, so a granted call stores `pending` and prefixes the note.

The job also reads:

```text
select illicit_id, external_id from core.external_ids where kind = 'steam'
select source_key, kind, display_name, base_url, reliability, enabled from core.ban_sources
```

Those grants already exist, and row security is on without a policy, so the selects return nothing until `sql/enable-reads.sql` is applied by the table owner. That script also inserts the GOKZ and approved SourceBans source rows. It does not grant any new function.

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

Politeness: user agent `IllicitTrustChecker/0.1 (+TRUST_CHECKER_CONTACT)`, `robots.txt` cached 24 hours and obeyed, at most one request per five seconds per host, exponential backoff on 429 and 5xx, Steam responses cached 24 hours, other results cached 7 days. HTML lookups fail closed when `robots.txt` cannot be fetched. Official API hosts (`api.steampowered.com`, `kztimerglobal.com`) still run if that fetch fails, and they still stop when a fetched `robots.txt` disallows the path.

## Environment

| Name | Required | Purpose |
| --- | --- | --- |
| `TRUST_CHECKER_DATABASE_URL` | job | `trust_checker` Postgres URL |
| `STEAM_API_KEY` | when Steam is on | Web API key, never logged |
| `STEAMHISTORY_API_KEY` | no | blank skips the source |
| `STEAMHISTORY_API_URL` | no | leave blank until the shape is known |
| `TRUST_CHECKER_CONTACT` | before any fetch | role address in the user agent |
| `TRUST_ADMIN_HASH` | desk | bcrypt (`$2a$`/`$2b$`/`$2y$`) or argon2 (`$argon2`) |
| `TRUST_SOURCE_STEAM` | no | `1` to enable |
| `TRUST_SOURCE_STEAMHISTORY` | no | `1` to enable |
| `TRUST_SOURCE_GOKZ` | no | `1` to enable |
| `TRUST_SOURCE_COMMUNITYBANLIST` | no | leave `0` until permission |
| `TRUST_CBL_API_URL` | no | leave blank |
| `TRUST_SOURCE_SOURCEBANS` | no | `1` to enable |
| `TRUST_CASE_FILE` | no | desk queue, default `data/cases.json` |
| `TRUST_CACHE_DIR` | no | default `.cache` |
| `TRUST_CASE_WEBHOOK_URL` | no | receives `{ event, case_url, band }` only |
| `TRUST_ADMIN_PUBLIC_URL` | with the webhook | public origin of the desk, no trailing path |
| `TRUST_ADMIN_INGEST_URL` | no | private URL of `GET`/`POST /internal/cases` |
| `TRUST_FETCH_LIMIT` | no | players per slow host per run, default 20 |
| `TRUST_STEAM_LIMIT` | no | Steam IDs per run, default 500 |
| `PORT` | desk | Railway sets this |
| `TRUST_COOKIE_SECURE` | no | `1` behind HTTPS outside production |
| `NODE_ENV` | no | `production` marks the session cookie Secure |

Generate the desk hash from `trust-checker/`:

```bash
npm install
node -e "const {bcrypt}=require('hash-wasm');const c=require('crypto');bcrypt({password:process.argv[1],salt:c.randomBytes(16),costFactor:12,outputType:'encoded'}).then(h=>console.log(h))" 'a long passphrase'
```

## Railway

Create two services from this repo. Set the root directory of both to `trust-checker`. Do not point them at the repository root; that root is the corporation site.

Railway volumes are per service, so the cron and the desk do not share a disk. Give the desk a volume mounted at `/data` and set `TRUST_CASE_FILE=/data/cases.json` on the desk. On the cron, set `TRUST_ADMIN_INGEST_URL` to the desk's private address, for example `http://<desk-service>.railway.internal:<port>/internal/cases`. The cron pulls decisions before it plans, then posts the queue back. The bearer token is `TRUST_ADMIN_HASH`. Keep that URL on the private network: the body has Steam IDs, the public webhook does not.

Cron service:

1. Config file `railway.cron.json`.
2. Start command `npm run job`. The process closes the database pool and exits. Railway skips the next run if this one is still alive.
3. Cron schedule `15 */6 * * *` (UTC, every six hours at minute 15). The minimum gap is five minutes.
4. Restart policy `NEVER`, already set in the config file.
5. No public domain.
6. Apply `sql/enable-reads.sql` once, as the core schema owner, before the first run that should see linked Steam IDs.

Desk service:

1. Config file `railway.web.json`.
2. Start command `npm start`.
3. Health check `/healthz`.
4. Generate a public domain and set `TRUST_ADMIN_PUBLIC_URL` to it.
5. Set `TRUST_ADMIN_HASH`, `PORT` (Railway injects it), and the volume path above.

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
