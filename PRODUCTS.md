# Omerta Chat and Atlantis Chat

| | Omerta | Atlantis |
| --- | --- | --- |
| Deploy branch | `main` | `atlantis` |
| Interface and server | Root `index.html` / `server.js` | Same root components, `PRODUCT_PROFILE=atlantis` |
| Branding | Zap, red / green | Trident, blue / gold |
| Economy | Omerta | Separate Atlantis database, accounts and coins |
| Arcade | Full Omerta selection | Typing, Pool, Chess, Feed, Place, Riff Rush; no wagers |
| Community | Omerta chat | Same chat dock, separate messages, PG restrictions |
| Providers | Omerta configuration | Steam, Google, Discord, Twitch when configured |

Atlantis now shares Omerta's actual navigation, settings, profile appearance, chat, inventory, shop, Rewards, previews and games. Steam B1 and Super Animal Royale refresh capabilities use Atlantis account records. Real provider sign-in and upstream inventory access still require live verification.

The old `apps/atlantis/public/index.html` and server are historical references, not the production interface. Its reviewed catalog and CA certificate are reused. The image includes shared Omerta code; PG restrictions are enforced by HTTP, request, WebSocket, item and reward policies, not just hidden buttons. This is not an adult-code-free source export.

## Deployment and cutover

Atlantis targets `https://ill.up.railway.app` and the Supabase project in `ATLANTIS_SUPABASE_PROJECT_REF` (Canada). Do not commit the project ref. Railway uses branch `atlantis`, root `/`, `Dockerfile.atlantis`, start command `node server.js`, healthcheck `/health`, one replica and IPv6 egress. Docker sets the product profile. Local `npm start` selects Atlantis; `npm run start:omerta` selects Omerta unless the environment overrides the profile.

**The release requires an administrator-applied Atlantis-only migration.** The database login `atlantis_runtime` stays restricted and cannot create tables. Startup verifies the product/schema markers rather than running Omerta's startup DDL.

Applying the migration makes the old prototype incompatible. Coordinate it with merging/deploying this release. It refuses a nonempty prototype account table rather than abandoning balances. See [the cutover runbook](support/ATLANTIS-SHARED.md).

Database/session credentials remain dedicated and server-side. Browser roles have no table grants; the server role has explicit row policies. Production PostgreSQL verifies TLS using the bundled Supabase CA. Callbacks use `ATLANTIS_ORIGIN/auth/PROVIDER/callback`.

## Releases and moderation

Merge shared changes from `main` into `atlantis`, then run both regression suites. Review new endpoints: Atlantis defaults unknown routes to unavailable. Do not merge Atlantis deployment settings back into `main`.

Atlantis removes adult mode/integrations, Kick, casinos, random coin prizes, wagers and unreviewed media integrations. Chat uses standard reactions, no GIFs or posted links, plus existing moderation tools. A PG policy is not a guarantee that all user-generated profiles, messages or pixels are appropriate. Assign moderators before public social use.

Both branches remain private. An open-source edition requires a deliberate export and license/asset review. Neocities and Tumblr remain on Omerta; this release does not replace their embeds. Costs remain separately allocated even under shared organizational billing.
