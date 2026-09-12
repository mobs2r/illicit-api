# Arcade refresh — September 11, 2026

## Delivered on the Omerta PR branch

- A single home heading, inside the welcome banner.
- Zap click rewards: one coin per accepted authenticated request; an account-row lock, atomic ledger write and replayable UUID receipt prevent duplicate credit. No client-supplied reward amount. A 100 ms database cooldown and 240 requests/minute account limit protect the endpoint. Existing audio volume/mute settings apply.
- Pachinko scores support fractional coins. Optional equipment wear uses a savepoint so a failed cosmetic update cannot abort the coin payment. Required item-slot awards remain part of the payment transaction. A failed payment no longer broadcasts a successful score. Balances over one million are not truncated during payout.
- Lottery rollover accepts either historical numeric IDs or current UUIDs; this path is also called when recording Pachinko wagers/losses.
- Crash and Pachinko controls precede the stage, with labelled inputs. The game panel scrolls when chat reduces available height; Pachinko keeps its 520:300 board proportions.
- The home carousel includes all 14 existing game-library integrations plus five playable arcade entries. Typing and Pool previews follow the original Atlantis composition; Pool uses equipped felt, cue skin and cue-ball artwork.

## Database change already applied

Supabase migration `pachinko_fractional_scores_and_zap_receipts` widens `pachinko_scores.score` to numeric(20,3) and adds a partial receipt lookup index on transactions. Verified 84.561 is preserved. It does not issue user rewards, rewrite historical balances, or change table access permissions. Startup schema setup includes the same definitions.

## Verification and limits

85 regression tests passed, plus the HTTP smoke, inline-script, embed, typing and authentication helper checks. Headless Chromium checked 390, 900 and 1440-pixel layouts, a reduced game viewport, and full local client initialization (19 carousel cards; no script errors). Offline visual tests block external images and account requests; they are not live wager or OAuth sessions.

The existing endpoint source-marker audit still fails on three pre-existing Navigation/Tumblr markers, also reproducible on the unchanged source. No live-user wagers were placed during validation.

This is a layout/payment repair, not a new probability model. Existing negative multipliers and payout rules are unchanged. In-flight rounds are still process-memory state, and a server restart can lose them. Durable round recovery and automatic reconciliation of historical failed payments remain future work. No historical credits have been guessed or issued. Hover video previews are deferred.

Atlantis navigation changes are separate on the `atlantis` branch. This PR does not switch Omerta hosting or ship adult/wager routes to Atlantis. Atlantis is not yet an Omerta feature mirror: chat, player trading, music and additional community modules still need isolated backend implementations and SFW review.
