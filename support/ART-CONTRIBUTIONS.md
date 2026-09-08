# Art Contributions: Operations

Apply the external `continued-dev.sql` update before enabling claims. The deployment does not run this migration or issue rewards automatically. The startup schema mirrors the required tables for new installations.

## Verify an Artist

1. Ask the artist to link their OAuth account in Settings.
2. Independently verify that the linked provider account belongs to the featured artist. A matching display name is not proof.
3. Using the existing administrator API-key authentication, POST `/api/admin/art/verify` with `artist` (exact catalog name), `provider`, and `providerUserId` (stable OAuth ID, not a username).
4. The artist can then use **Claim Art Rewards** in Art. Each eligible artwork pays **50,000 CrabCoin** once, transactionally. Repeated claims and account relinking do not repeat a payout.

Bindings cannot be overwritten through this endpoint. Resolve ownership disputes manually before any binding. Never delete reward ledger rows to fix an account: they prevent duplicate payouts. No artist bindings or payouts were created during development.

The public leaderboard excludes restricted artwork. Restricted rewards require explicit opt-in and server-verified access; public totals do not expose those contributions.

## Social Discovery

Existing credits were reviewed; additions were limited to attributable artist-controlled pages. Unverified matches were not guessed. BerrySlush's replacement X account was supplied by the owner.

- NiixARTs: https://bsky.app/profile/niixarts.bsky.social and https://niixarts.itch.io/
- Claushowx: https://vgen.co/claushowx
- scstrangevt: https://bsky.app/profile/scstrangevt.bsky.social
- Aussie_Kitten: https://www.furaffinity.net/user/aussiekitten/
- tikovka_pumpkin: https://www.furaffinity.net/user/tikovkapumpkin/
- fizzlefer: https://ko-fi.com/fizzlefer/commissions
- LLivael: https://www.furaffinity.net/user/llivael/
- applieio: https://bsky.app/profile/applieio.bsky.social
- LashSleeper: https://bsky.app/profile/lashsleeper.bsky.social
- asdfh_sketch: https://www.fiverr.com/asdfh_sketch

New links whose destinations identify themselves as adult-focused are omitted unless the existing adult-access gate permits them.

## X Deployment Follow-Up

Observed production OAuth failures occurred after token exchange, when X's user-profile endpoint returned HTTP 403. The new diagnostics distinguish this from a bad secret or database provider constraint. Check the application's X API project/access configuration; do not rotate working credentials speculatively. The external SQL update also extends the legacy provider check to accept X. Neither production settings nor SQL were changed by this code pass.
