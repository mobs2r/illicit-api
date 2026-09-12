# Live Arcade: deployment and boundaries

This follow-up supersedes the first slice's solo-only descriptions in ARCADE-REDUX.md. Wagers remain disabled.

## Chess

Choose Multiplayer, create a room, and send its code to another signed-in player. Rejoining restores the same game. White is the creator; Black's join starts ten-minute clocks, with no increment. Disconnecting does not pause them. Waiting invitations expire after one day. Names and avatars are profile snapshots at join time.

The larger board supports dragging pieces, keyboard input, and castling by dragging the king two squares or onto its rook. Castling through check or without rights remains illegal. Standard legal moves, promotion, draw rules and resignation use chess.js. The server validates online membership, turns, moves and expected ply under a database row lock. Lost responses are recovered by reading the room. Multiplayer rooms persist across restarts; computer and local-device games remain browser-local. The computer is a modest two-ply opponent.

## Feed

Run **one Railway replica** for this shared arena. The server owns the live in-memory simulation; it is not distributed. Restarting or deploying creates a fresh free arena without changing coins. Horizontal scaling requires a room directory and routing to authoritative hosts.

- 20 Hz simulation and 10 Hz snapshots; up to 32 connected players/spectators plus 16 skinned bots.
- Clients send movement intent, never positions or mass. The server controls collisions, food, split/eject cooldowns and respawning.
- Death becomes spectating. Rejoining does not reset anyone else. No names are painted over skins.
- Authenticated reconnects can resume surviving cells for 15 seconds. Disconnected cells remain vulnerable. Guests get a temporary identity per connection. Backgrounding does not freeze the world.
- Omerta supplies normal catalog SVG skins to its trusted game frame; standalone frames use procedural fallback skins. Signed-in players use their server-stored equipped ball and local cosmetic trail colors.
- Origin checks, bounded payloads, backpressure, connection/input limits, handshake timeout and periodic token validation provide prototype protections, not a claim of load certification.

## Place

The new fullscreen-capable map uses Web Mercator (approximately ±85.05° latitude), 2,048×2,048 logical regions, and 1,500×1,500 pixels per region. That is 3,072,000 positions per axis, stored sparsely. The requested 1.5× is interpreted as linear resolution, not area: equal region counts have 2.25× as many positions.

Every RGB/hex color is available. Confirmation costs exactly 1 coin; selection, pan, zoom and region navigation are free. World pixels and receipts have separate tables; the original 96×96 board and its receipts are preserved. Atomic debit/ledger/pixel/receipt writes and account-scoped pending receipts retain retry safety. World receipts also record previous color for operator auditing.

Paint at zoom 15+. World overview shows geography; painted pixels are fetched only for bounded nearby views (8,192 positions per axis maximum, 20,000 returned rows). Dense views request more zoom. Aggregated paint tiles for overview artwork are not implemented yet.

Leaflet 1.9.4 is pinned and served locally. OpenStreetMap's standard raster service is the default, with visible attribution, normal browser cache/referrer behavior, and no bulk/offline tile downloads. Automated tests use fixture tiles instead of panning against community servers. This provider is best-effort, without an SLA; arrange appropriate hosting before significant paid-public traffic. `PLACE_MAP_TILE_URL` changes the public HTTPS tile template; never include private server credentials. Alternative providers may need additional attribution edits.

References: [Leaflet API](https://leafletjs.com/reference.html), [OpenStreetMap tile policy](https://operations.osmfoundation.org/policies/tiles/), [Map attribution](https://www.openstreetmap.org/copyright).

## Database and verification

Apply both migrations in order on forks: `20260912020822_place_board.sql`, then `20260912024523_multiplayer_world.sql`. Both are already applied to Omerta. The new schema was exercised inside a rolled-back SQL transaction before applying; RLS and revoked browser grants were verified afterward. No continued-dev.sql rerun is required for these additions there. Original tables and user balances were not modified. No-policy advisories are intentional for server-only tables.

`multiplayer.test.js` exercises the real room engine with a serialized in-memory database adapter, both castling sides, turn/revision/timeout enforcement, Feed movement bounds and continued simulation after death. It is not a Postgres concurrency/load test. `new-games-browser-check.cjs` covers drag/castling, two chess accounts and room reload using that adapter, two browsers on the actual Feed WebSocket service, and custom-color Place lost-response/reload retry using mocked debit responses. Map tiles are fixtures. Navigation and Rewards retain separate regression tests.

Still needed before wider scale: load/reconnect stress tests, distributed Feed hosting, map overview paint tiles, moderation UI, tested rollback/refund workflows and retention policies. No wagers, stake custody or payouts are enabled.
