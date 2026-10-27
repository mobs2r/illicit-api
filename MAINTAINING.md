# Maintaining Illicit API

This is the handbook for keeping Illicit API healthy over the long run. Any contributor, human or AI, should be able to start here cold and ship a safe change. If something here is out of date, fixing this file is part of the change.

## The ecosystem

| Site | Code | Branch | Hosting |
| --- | --- | --- | --- |
| Omerta Chat ([omerta.chat](https://omerta.chat)) + Illicit API | `mobs2r/crabcoin-api` | `omerta` | Railway |
| Atlantis Chat ([mobs2r.tumblr.com](https://mobs2r.tumblr.com)) | `mobs2r/crabcoin-api` | `atlantis` | Railway |
| cod.city | `mobs2r/cod.city` | `main` | Railway |
| gk.style (gKnuckle portal) | `mobs2r/gknuckle-portal` | `main` | Railway |
| Tor mirrors | `services/tor-onion` in this repo | `omerta` | Railway |
| illicit.page | `mobs2r/illicit-page` | `main` | mmm.page |

**Data:** Supabase Postgres. Never run a local database for a hosted instance.

**Atlantis:** it shares the Omerta interface. Port shared fixes from `omerta` to `atlantis` by cherry-pick. The Atlantis build rewrites the word "Omerta", so shared files such as `support/arcade-lab/fx.js` must not contain it.

## Layout

- **`server.js`:** the whole Express API, roughly 30k lines. Search it by route: `grep -n "app.post('/api/private/gknuckle" server.js`.
- **`index.html`:** the single-file web client. `support/build-frontend.js` runs on `npm start`.
- **`supabase/migrations/*.sql`:** schema changes. Each file must be idempotent (`create … if not exists`, `do $$ … $$` guards).
  - Supabase applies these files. New Chaster and Locked Launch SQL does not belong in `prepareAuthSchema`, the boot `pool.query(fs.readFileSync(...))` list, or `support/start-up.sql`.
  - New Chaster objects live in the Postgres schema `chasterstrike`. Create `omerta_app` as `NOLOGIN NOBYPASSRLS` when it is missing, enable and force row level security, and add an `omerta_app_all` policy. Grant only the sequences those tables use.
  - Migrations already on the boot list stay there so existing installs keep starting. Do not add new files to that list.
- **`support/arcade-lab/`:** iframe games (Riff Rush, Place, Feed, Chess, Pachinko …) and the shared FX layer.
- **`support/*.test.js`:** source-level and HTTP smoke tests. **`support/*-browser-check.cjs`:** slower Playwright checks.
- **`services/`:** separately deployed helpers: `cs2-demo-resolver` and `tor-onion`.

## Rules that keep it alive

1. **Money moves through the ledger.**
   - Every coin, bugz or B1 change runs in a transaction.
   - It writes a `transactions` row.
   - Retries are made safe by an advisory lock on the request or event id.
   - Never trust a total sent by a browser or game server.
2. **Private routes need `requireApiKey`.** Browser routes that change state stay same-site; the cross-site guard is in the security-header middleware.
3. **Migrations only add.** Widen a check constraint with a guarded `do $$` block. Never drop or rewrite live data in a boot migration.
4. **No secrets in git.** Configuration comes from Railway variables; `.env.example` documents them with placeholder values.
5. **Brand constants:**
   - The coin image is `COIN_ICON_URL`, with a 🪙 fallback when it can't load.
   - The roach tiers are xenium 20, platinum (`silver` in code) 5 and gold 1. Plain roaches are worth nothing.
6. **Transport:**
   - Plain-HTTP browser visits on the known hosts redirect to HTTPS.
   - `/.well-known/security.txt` is served from code. Its `Expires` date rolls forward by itself.
   - `ONION_URL` turns on the `Onion-Location` header. See `services/tor-onion/README.md`.

## Shared Illicit footer

illicit.page, cod.city, gk.style and Chaster-Strike share one bottom bar:
- the ILLICIT CORPORATION mark, with an optional partner mark after a ×
- three links, in this order: Platform (illicit.page/#platform), the chat server (Omerta Chat or Atlantis Chat), and the game or service integration (Chaster, White Knuckle, Mayflash …)

The CSS block that starts with the comment `/* Illicit footer: one bottom bar ...` is copied verbatim into:
- `support/chasterstrike/extension.css` here
- `web/brand.css` in cod.city
- `public/style.css` in gknuckle-portal
- `index.html` in illicit-page

Change all four copies together. A site sets only `--illicit-footer-bg` and the `--if-*` colour tokens.

## Before every push

Before rotating `SESSION_SECRET` or an API/database value used by its fallback,
run `npm run audit:credentials` inside the existing application environment.
It uses a read-only transaction and prints only aggregate decryption counts.
An unreadable ciphertext exits with code 2: preserve the row and recover the
original encryption secret before any cutover. Database errors exit with code 1.
Do not replace unreadable credentials with empty values, and do not print or
export their plaintext during recovery.

```sh
npm ci       # first time only
npm test     # about 10 s: gKnuckle ledger, 500+ unit and source tests, endpoint audit, HTTP smoke tests
```

GitHub Actions runs the same `npm test` on every push and pull request to `omerta` and `atlantis` (`.github/workflows/test.yml`). A red run blocks nothing automatically, but fix it before anything else.

If you touched a game or controller code, also run the matching browser check:

```sh
CHROMIUM_PATH=/path/to/chromium npm run check:rhythm:browser
npm run check:wiimote:browser
npm run check:donations:browser
```

## Recording changes

Add a line to `CHANGELOG.md` under **Unreleased** in the same commit as the change: what changed for players or operators, in plain words. When a batch ships to Railway, rename **Unreleased** to the date.

## Open items

- **Registrar forwarding:** omerta.chat still goes through registrar URL forwarding. Add it as a Railway custom domain and switch the forwarding off. That chain is what web-filter vendors flag.
- **Onion gateway:** not deployed yet. Follow `services/tor-onion/README.md`, then set `ONION_URL` on each site.
- **gKnuckle odds:** base odds in gk.style's `items.json` are placeholders until the real in-game weights are filled in. The gamemode should read `GKPortal.Odds`.
- **RUSH demo parser:** `scripts/build-demoparser2.sh` compiles a patched demoparser2 during the Omerta Railway build. Remove that script, `vendor/demoparser2`, and `support/chasterstrike/demoparser.cjs` once an npm release parses rush_001.
- **Public release:** the code is MIT-licensed but not public yet. Before going public:
  - run a full-history secret scan (gitleaks)
  - rotate keys
  - do a security pass on payments, the ledger and age verification
  - check committed assets for third-party content
