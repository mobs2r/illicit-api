# ResupplyLocker for WEBFISHING

ResupplyLocker is a public GDWeave mod that connects WEBFISHING to one Illicit API instance without shipping a server secret. The current release targets WEBFISHING Steam build `16887780` and GDWeave `2.0.14`.

## Install

1. Install GDWeave for WEBFISHING.
2. Download `ResupplyLocker-WEBFISHING-GDWeave.zip` from `https://illicit.page/?downloads`.
3. Extract `ResupplyLocker` into `<WEBFISHING>/GDWeave/mods/`.
4. Start the game through Steam. A red lightning marker in the main menu confirms that the bridge loaded.
5. Click the cloud icon beside WEBFISHING's save selector, confirm the Illicit API host, and choose **Connect Cloud Profile**.

The cloud button does not create or overwrite a fifth local save. It saves the active native slot before switching, then runs with local saving disabled while the server profile supplies the wallet, character, and WEBFISHING inventory. The game's four normal save slots remain untouched. The default API host is `https://illicit.up.railway.app`, branded as `illicit.page`; the Cloud dialog can point the profile at another HTTPS Illicit API instance. Tokens, sessions, balances, inventories, presence, and compatible lobbies are isolated by normalized API origin.

The GDWeave bridge does not require Lure and the release archive contains one runtime only.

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

Native profiles do not start an economy session and do not write ResupplyLocker item events.

## Economy and anti-cheat boundary

The server, not the client, is the wallet authority. It only accepts the reviewed game build and generated catalog, recomputes fish sale values from trusted definition, size, and quality data, requires a verified acquisition receipt before a sale, rejects reused local references and event nonces, enforces ordered event sequences, rate-scores impossible acquisition streams, and quarantines suspicious sessions. Shop purchases are deducted from the API wallet before the next balance mirror.

No client-only mod can be made Cheat Engine-proof. A modified client can lie about local gameplay, so valuable or competitive economies should add dedicated-server or peer corroboration before raising reward limits. This release prevents arbitrary client-supplied coin amounts, definitions, and direct grants from becoming authoritative.

The generated native catalog is not stored in git. Rebuild it with `node build-catalog.js` after recovering and reviewing a new official WEBFISHING build, upload that JSON to the external file host, and set `WEBFISHING_CATALOG_URL`. Do not silently reuse build `16887780` approval for a changed executable. When the URL is empty, the server keeps an empty catalog and continues to start.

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
- `GET /api/integrations/webfishing/join/:sessionId`

All routes except Steam authentication and the join redirect use `Authorization: Bearer <scoped token>`.

Legacy client-authoritative sale and purchase routes return `410 Gone`. Native save upload/download routes also return `410 Gone`; ResupplyLocker never replaces or deletes the game's save files.

## Files

- `gdweave/IllicitWebfishingBridge.dll` — reviewed release DLL. It is not in git. The download archive fetches it asynchronously from `WEBFISHING_BRIDGE_DLL_URL`, caches it, and omits it with an install note when that URL is empty. A configured URL that times out or fails returns HTTP 504 or 502 instead of a partial zip. Set `WEBFISHING_BRIDGE_DLL_SHA256` to the DLL's sha256 hex digest to reject a file that does not match before it is cached or served. An empty digest still serves the file and logs a warning.
- `gdweave/manifest.json` — GDWeave metadata.
- `gdweave/config.example.json` — optional initial host configuration.
- `gdweave/bridge/` — C# source; ignored `bin` and `obj` files are not distributed.
- `WEBFISHING_CATALOG_URL` — generated, build-pinned native item definitions, hosted outside the repository.
- `build-catalog.js` — maintainer-only catalog generator. It writes `catalog.local.json`, which is gitignored.
- `lure/` and `bepinex/` — legacy reference implementations; not part of the GDWeave release archive.

Never add `API_SECRET`, a Steam publisher key, or a reusable administrator credential to this folder or a downloadable client package.
