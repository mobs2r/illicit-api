# Omerta Chat and Atlantis Chat

| | Omerta | Atlantis |
| --- | --- | --- |
| Deploy branch | `main` | `atlantis` |
| Runtime | Root `server.js` | `apps/atlantis/server.js` |
| Railway build | Existing Omerta configuration | Service Dockerfile path `Dockerfile.atlantis` |
| Database | Existing Omerta project | Separate Atlantis project; never Omerta's URL |
| Identity | Omerta providers and account links | Steam, Google, Discord, Twitch with dedicated configuration |
| Product scope | Experimental arcade/community network | SFW practice games, collections and daily coins |

Atlantis is a private prototype. It has the original blue overview banner, typing and pool practice, a library, 80 reviewed Omerta arcade items plus five Atlantis items, equipment, badges and daily streak rewards. Chat, multiplayer, account linking, B1/SAR rewards and complete Omerta interface parity are still future work. Practice games do not award coins from untrusted browser scores. No wagering routes, adult integrations or adult mode are shipped in its container.

## Deployment

The recreated Atlantis service targets `https://ill.up.railway.app`, with Supabase project `ojryqdfdjhkflrbjpagn` in Canada. Its server uses the dedicated `atlantis_runtime` database role; row-level policies and table grants permit only that role, while browser roles have no table privileges. Database passwords and the fresh session secret live in Railway only. Steam's existing public-profile API key is referenced temporarily; Steam identities and accounts still live solely in Atlantis. Other providers need their Atlantis callback registrations before enabling.

Use repository `mobs2r/crabcoin-api`, branch `atlantis`, repository root `/`, and Dockerfile path `Dockerfile.atlantis` in Railway's service settings. Set start command `node server.js`, healthcheck `/health`, and IPv6 egress enabled for Supabase. Railway's current API rejects the deprecated `railway.json` configuration option, so these settings live on the service. The Docker build copies only Atlantis runtime files into `/app`; `node server.js` inside that container is Atlantis. Do not point this service at `main` or override the build with Omerta's commands.

Set `ATLANTIS_DATABASE_URL`, `ATLANTIS_SESSION_SECRET`, `ATLANTIS_ORIGIN` and either a private password or explicit `ATLANTIS_PUBLIC_RELEASE=true`. See `apps/atlantis/.env.example`. Database startup checks refuse Omerta tables. Session secrets, accounts, inventories and balances remain separate.

External continuation SQL must be applied only to its designated database. Do not run the entire mixed Omerta/Atlantis continuation file against either project. A Railway build succeeds only if its dependency lock installs; deployment becomes healthy only after the separate database installation passes `/health`.

The container includes Supabase's public CA certificate, downloaded over HTTPS from `https://supabase-downloads.s3.ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt`. `ATLANTIS_DATABASE_CA_FILE` scopes it to the Postgres connection and forces `sslmode=verify-full`; TLS verification is never disabled. Certificate SHA-256: `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.

Provider callbacks are `ATLANTIS_ORIGIN/auth/PROVIDER/callback`. Steam-only users do not need an app email or password. Google, Discord and Twitch stay unavailable until their Atlantis client configuration is complete. Steam errors shown on Steam itself require Steam sign-in to succeed before our callback can run.

## Releases and synchronization

Omerta updates target `main`; Atlantis updates target `atlantis`. Bring shared fixes from `main` into `atlantis`, then review the Atlantis Dockerfile, startup command, app directory and SFW boundaries before pushing. Do not merge the Atlantis deployment configuration back into `main`. Run `node --test apps/atlantis/test/*.test.js support/atlantis-catalog.test.js`.

The two products remain private. This repository's shared history is not an Atlantis-only open-source distribution. Neither code synchronization nor a healthy server proves a successful real provider login.

Neocities and Tumblr remain on Omerta. Generate an Atlantis wrapper only for a verified Atlantis origin with `node apps/atlantis/support/render-neocities.js https://VERIFIED-HOST`; first verify `/health`, `/api/config` and every static asset. Do not upload raw app HTML without its assets or copy a placeholder origin into an iframe.

Costs are tracked separately for each deployment, including database/compute, provider subscriptions and domains. Shared organizational billing does not combine the two economies.
