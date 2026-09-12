# Arcade redux worklist

This is an implementation tracker, not a claim that every game has been rebuilt.

**Multiplayer/world-map follow-up:** See [LIVE-ARCADE.md](LIVE-ARCADE.md) for the current Chess, Feed and Place implementation. It supersedes the first slice's solo-only descriptions below, including the original Place palette/size. Both additive migrations are already applied to Omerta. Wagers remain disabled.

## First verified slice

- Navigation: larger avatar opens the existing avatar settings; username still opens the public profile. Tighter, centered welcome layout.
- Crash and Pachinko thumbnails: render the equipped trail with the same canvas functions used in gameplay, cached by loadout and theme.
- Pool: fixed 60 Hz simulation independent of display refresh rate; direction-preserving velocity limits; substep-independent pocket drag; pocket detection before cushion reflection; proportionate pocket wells and a reduced-motion-aware sinking animation.
- Existing gameplay endpoints, rewards, fees, account state, and shop inventory remain unchanged.

## Remaining existing-game work

- Pool: broader collision and pocket-jaw scenarios, cue feedback, bot tactics, and complete mobile/keyboard play review.
- Typing: preserve the current passage and scoring rules; review input, restart, progress, and completion feedback across devices.
- Pachinko: review launch/settlement feedback, actual board presentation, sound, and chat-open controls without changing server outcomes.
- Roulette: improve betting-table readability, selection feedback, and keyboard/touch operation while preserving settlement rules.
- Crash: review bet/cash-out state transitions, reconnection, graph presentation, and control reachability while preserving server-authoritative timing.

## New games: decisions and acceptance criteria

- **Chess is playable:** free computer opponent or two players on one device; original white/black SVG pieces; legal moves, checkmate, castling, en passant, promotion choice, draws, flip, restart, and resignation. It is not online multiplayer. Games are not persisted after a reload. The computer uses a modest two-ply search, not a competitive chess engine.
- **Feed is playable:** free solo bot arena with the equipped ball and trail colors, food, splitting, ejection, merging, viruses, elimination, and free restart. No coins are spent or earned. This is not yet an authoritative online arena.
- **Place is playable:** shared persistent 96×96 canvas; exactly 1 coin per confirmed pixel; 16 standard colors plus owned usable shop-felt colors. Selection, panning, and zooming are free. Server-side account and pixel locks protect concurrent placement; debit, pixel, receipt, and ledger entry commit together. Pending receipts survive a reload and retries cannot debit twice. Same-color placements are rejected without charge.

The user confirmed free Feed and optional wagers, and 1 coin per Place pixel. Feed wager transfer rules are still undecided. Feed and Chess wagers remain disabled: no entry fees, stake custody, cash-out, or live-player payouts have been implemented. Define full-pot versus entry-only transfer, banking, disconnects, timeouts, draws, anti-cheat, and server-authoritative settlement before enabling them.

## New-game deployment and maintenance

- Game modules live in `support/arcade-lab/`, served through explicit `/arcade-lab/:game` and `/arcade-assets/:file` allowlists. The parent passes session/theme/loadout context only to its trusted API origin; credentials never appear in iframe URLs or DOM attributes.
- Chess rules use pinned `chess.js` 1.4.0. Run the normal dependency installation before starting the server.
- Apply `supabase/migrations/20260912020822_place_board.sql` to each independent instance. This additive migration was applied and verified on Omerta's Supabase project for this change; no continued-dev.sql rerun is required for Place there. Atlantis was not changed.
- Place tables are server-only: RLS enabled, no browser policies, anon/authenticated grants revoked. Supabase's informational "RLS enabled, no policy" notice is intentional for these tables.
- Operators can audit placement account/coordinates/colors through `place_receipts` and the `place_pixel` ledger reason. A moderation UI, automated abuse detection, revision history/rollback tooling, and board expansion remain follow-up work; do not describe them as shipped.
- Checks: `support/place.test.js` covers transaction order, replay, bad input, funds, ownership, rollback, and chess rules. `support/new-games-browser-check.cjs` exercises real served assets and embedded UI with mocked account/Place responses, including a dropped response followed by a reload and a single-charge retry. It needs Playwright with Edge; set `PLAYWRIGHT_MODULE` or `NODE_PATH` when installed outside this project. Optional `QA_SCREENSHOTS` selects an existing output directory. No real user coins are spent by these tests.

Use original code, art, branding, and interface design; emulate the requested game mechanics rather than copying another game's assets or service.

## Release gate

New paid modes must not launch with client-only balance changes, temporary in-memory persistence, or placeholder payment success. Test insufficient balance, duplicate requests, disconnect/retry, authorization, and concurrency before enabling fees. The Place schema is additive; existing accounts, balances, rewards, and game settlements are not migrated. Full multi-session load testing and moderation tooling remain necessary before promoting Place beyond a small prototype release.
