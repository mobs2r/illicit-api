# ResupplyLocker for WEBFISHING

ResupplyLocker is a public GDWeave mod that connects WEBFISHING to one Illicit API instance without shipping a server secret. The current release (1.2.0) targets WEBFISHING Steam build `16887780`, GDWeave `2.0.14`, and requires Lure.

## Install

With a mod manager (r2modman, Gale, Thunderstore Mod Manager):

1. Download `ResupplyLocker-WEBFISHING-Thunderstore.zip` from `https://illicit.page/?downloads` (or the WEBFISHING page of the Omerta inventory).
2. Import it as a local mod in a WEBFISHING profile. The package declares GDWeave and Lure as dependencies.
3. Launch through the mod manager with Steam running. A red lightning marker in the main menu confirms that the bridge loaded.

Manual: install GDWeave and Lure, then extract `ResupplyLocker` from `ResupplyLocker-WEBFISHING-GDWeave.zip` into `<WEBFISHING>/GDWeave/mods/`.

Then click the cloud icon beside WEBFISHING's save selector, confirm the Illicit API host, and choose **Connect Cloud Profile**. On the first connect, leave **Bring this save's level, journal and upgrades** ticked to seed the cloud profile from the native slot that is currently loaded.

The cloud button does not create or overwrite a fifth local save. It saves the active native slot before switching, then runs with local saving disabled while the server profile supplies the wallet, character, WEBFISHING inventory, and cloud progression. The game's four normal save slots remain untouched. The default API host is `https://illicit.up.railway.app`, branded as `illicit.page`; the Cloud dialog can point the profile at another HTTPS Illicit API instance. Tokens, sessions, balances, inventories, presence, and compatible lobbies are isolated by normalized API origin.

Lure is a hard dependency (`Sulayre.Lure` in the GDWeave manifest), so GDWeave refuses to load the bridge without it and mod managers install it automatically. Each release archive contains one runtime only.

## Cloud progression saves

Wallet and items stay server-authoritative through the event stream below. Everything else a native save holds is stored as a sanitized progression snapshot in `webfishing_cloud_saves`:

- Synced: level and XP, journal, active and completed quests, rod/bait/lure upgrades and selections, buddies, guitar shapes, saved tags, voice, equipped cosmetics (only those the server inventory owns).
- Never synced: money, inventory, hotbar, locked refs, aquarium fish, mail, loans.

The mod hydrates the snapshot once per game run, exports changes every few seconds, and the C# bridge uploads them about every 10 seconds and once more when the session ends. Only the account's live session may write (`409` otherwise). A native slot can seed an empty cloud save once (`source: native_import`); after that the cloud copy is canonical. The inventory's WEBFISHING page shows the save summary.

## Thunderstore package

`thunderstore/` holds the Thunderstore manifest, icon, README and changelog. `node support/integrations/webfishing_lure/build-thunderstore.js` writes `dist/ResupplyLocker-WEBFISHING-Thunderstore-<version>.zip`, bumping the GDWeave and Lure dependency versions to the latest Thunderstore releases (pass `--offline` to keep the pinned ones). Upload that ZIP at thunderstore.io under the WEBFISHING community. The site serves the same layout at `/downloads/resupplylocker-webfishing-thunderstore.zip`.

## Building the DLL

`gdweave/bridge/` builds with the .NET 8 SDK and C# 13 against the `GDWeave.dll` and `Serilog.dll` from a GDWeave 2.0.14 install: `dotnet build -c Release -p:GDWeaveCore=<path to GDWeave/core>`. Copy `bin/Release/net8.0/IllicitWebfishingBridge.dll` over `gdweave/IllicitWebfishingBridge.dll` and keep `ModVersion`, `gdweave/manifest.json` and `thunderstore/manifest.json` on the same version.

## Runtime contract

The client requests a Steam user-auth ticket from the running Steam client and exchanges it at `POST /api/integrations/webfishing/steam-auth`. The returned token is scoped to the linked Steam account and WEBFISHING routes. It cannot call private or administrator APIs.

When the ResupplyLocker cloud profile is connected, the bridge:

- starts an authenticated, build-bound game session;
- mirrors the API wallet into WEBFISHING's money display;
- hydrates the server-owned WEBFISHING inventory and applies the profile's supported avatar loadout;
- reports lobby presence and publishes a Steam join link while the lobby is open;
- stamps lobbies with a hashed instance key and hides or rejects lobbies from other instances;
- records item acquisition, sale, and shop-purchase events using a rotating nonce and monotonic sequence;
- closes presence when a native save is selected or the game exits.
- attaches an active WEBFISHING Locked Launch session by account ID, mirrors only its verified Chaster status into the local bridge-state file, and records bounded session and economy event summaries in the Locked Launch audit log.

Native profiles do not start an economy session and do not write ResupplyLocker item events.

The WEBFISHING client never receives a Chaster OAuth token or Locked Launch bridge token. Its Steam-authenticated integration token can only read the sanitized `locked_launch` state included with its own session responses. This keeps the game bridge useful without expanding the mod's authority.

## Economy and anti-cheat boundary

The server, not the client, is the wallet authority. It only accepts the reviewed game build and generated catalog, recomputes fish sale values from trusted definition, size, and quality data, requires a verified acquisition receipt before a sale, rejects reused local references and event nonces, enforces ordered event sequences, rate-scores impossible acquisition streams, and quarantines suspicious sessions. Shop purchases are deducted from the API wallet before the next balance mirror.

No client-only mod can be made Cheat Engine-proof. A modified client can lie about local gameplay, so valuable or competitive economies should add dedicated-server or peer corroboration before raising reward limits. This release prevents arbitrary client-supplied coin amounts, definitions, and direct grants from becoming authoritative.

The generated native catalog is `catalog.json`. Rebuild it with `node build-catalog.js` after recovering and reviewing a new official WEBFISHING build; do not silently reuse build `16887780` approval for a changed executable.

## Inventory and trades

Verified WEBFISHING acquisitions are stored as distinct `webfishing:*` instances in the Omerta inventory. The web trade window shows exact instances in a Steam-style grid and supports double-click and drag/drop, with up to four items on each side. A trade containing WEBFISHING items is blocked while either participant has an active WEBFISHING session, preventing simultaneous web and in-game movement.

## Public endpoints used by the release

- `POST /api/integrations/webfishing/steam-auth`
- `POST /api/integrations/webfishing/session/start`
- `POST /api/integrations/webfishing/session/heartbeat`
- `POST /api/integrations/webfishing/session/end`
- `POST /api/integrations/webfishing/events/commit`
- `GET /api/integrations/webfishing/profile`
- `GET /api/integrations/webfishing/balance`
- `GET /api/integrations/webfishing/inventory`
- `GET /api/integrations/webfishing/avatar`
- `GET /api/integrations/webfishing/cloud-save`
- `PUT /api/integrations/webfishing/cloud-save`
- `GET /api/integrations/webfishing/join/:sessionId`

All routes except Steam authentication and the join redirect use `Authorization: Bearer <scoped token>`.

Legacy client-authoritative sale and purchase routes return `410 Gone`. The old native save mirror routes (`/save`) also return `410 Gone`; ResupplyLocker never replaces or deletes the game's save files, and progression lives at `/cloud-save` instead.

## Files

- `gdweave/IllicitWebfishingBridge.dll` — reviewed release DLL used by the download archive.
- `gdweave/manifest.json` — GDWeave metadata.
- `gdweave/config.example.json` — optional initial host configuration.
- `thunderstore/` — Thunderstore manifest, icon, README and changelog.
- `build-thunderstore.js` — builds the uploadable Thunderstore ZIP.
- `gdweave/bridge/` — C# source; ignored `bin` and `obj` files are not distributed.
- `catalog.json` — generated, build-pinned native item definitions.
- `build-catalog.js` — maintainer-only catalog generator.
- `lure/` and `bepinex/` — legacy reference implementations; not part of the GDWeave release archive.

Never add `API_SECRET`, a Steam publisher key, or a reusable administrator credential to this folder or a downloadable client package.
