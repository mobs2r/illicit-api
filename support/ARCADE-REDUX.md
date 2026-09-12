# Arcade redux worklist

This is an implementation tracker, not a claim that every game has been rebuilt.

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

These games are not implemented or charged by this change.

- **Chess:** decide computer opponents versus live multiplayer first. Include legal move enforcement, check/checkmate/stalemate, promotion, castling, en passant, repetition/draw rules, accessible board controls, and restart/resign handling.
- **Feed:** original cell-eating game with Omerta cosmetics. Decide computer opponents versus live multiplayer and the entry fee. Proposed prototype fee: 10 coins, no coin winnings. Require a server-authorized entry receipt, retry-safe charging, clear elimination/re-entry, bounded world population, and input validation.
- **Place:** original collaborative pixel board. Confirm per-pixel pricing (proposed: 1 coin). Require persistent board revisions, server-side ownership checks for cosmetic palettes, atomic debit plus placement, retry-safe receipts, rate limits, moderation/rollback, and coherent concurrent updates.

Use original code, art, branding, and interface design; emulate the requested game mechanics rather than copying another game's assets or service.

## Release gate

New paid modes must not launch with client-only balance changes, temporary in-memory persistence, or placeholder payment success. Test insufficient balance, duplicate requests, disconnect/retry, authorization, and concurrency before enabling fees. No production database or hosting changes are part of this first slice.
