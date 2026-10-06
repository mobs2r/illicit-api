# Atlantis shared-interface release

## Shared features

Atlantis renders root `index.html` through `atlantis-interface.js`. It is neither an iframe over Omerta nor connected to Omerta's economy. Window geometry, navigation, chat dock, corner guide, profile fonts/colors, settings, collection and games come from the same source.

- Typing and Pool retain shared gameplay and equipped cosmetics. Pool bots are free practice, without stake or payout; paid-session Pool challenges are omitted rather than offering impossible claims. Verified Typing runs still earn coins with the shared B1/SAR bonuses.
- Chess has the shared drag board, castling, player cards and persisted multiplayer rooms.
- Feed has the ongoing arena, skinned bots and player cosmetics, without wagers. Use one replica; this in-memory arena resets on restart.
- Place has the world board and color picker, at one coin per pixel. Pixels and Chess rooms persist in PostgreSQL. A pixel purchase is not a wager.
- B1/SAR refresh uses the linked Steam identity and dedicated database. No Omerta balances/accounts are imported.
- Daily check-in starts at 100 coins, increasing by 1% per consecutive reward day to 130. Missing a day resets the streak. This affects check-in only, not every earning source. Reward days use the shared server reset clock. Other challenge payouts remain fixed. The trident pays one coin per accepted signed-in click, without a random jackpot.
- The library exposes reviewed Super Animal Royale and WEBFISHING entries, not external reward bridges or unreviewed downloads.

## Coordinated database cutover

Target **only Atlantis: `ojryqdfdjhkflrbjpagn`**. Never apply this migration to Omerta (`fsaksmrgevuzdpcsfexj`). Do not paste mixed historical `continued-dev.sql` into either project.

1. Confirm the PR targets `atlantis`, not `main`, and schedule the cutover. Keep the prototype live until the operator approves interruption.
2. Recheck `atlantis_installation` and the count of `atlantis_accounts`. The migration aborts if prototype accounts exist: migrate those identities/balances explicitly instead of deleting them. Preserve a database backup before production cutover.
3. Through an administrator connection, apply `supabase/migrations/20260912033436_atlantis_shared_interface.sql` to Atlantis using a migration-aware deployment tool. It locks prototype accounts and makes that archived table read-only after installation.
4. Merge the release into `atlantis` and deploy `Dockerfile.atlantis`. The old prototype cannot run on this new schema; the new server refuses to start without it. Do not roll back only the image after new accounts exist: use a forward fix or coordinated database restore.
5. Verify `/health`, `/ready`, `/api/auth/config`, successful Steam login, B1 refresh, chat between two accounts, daily claim plus duplicate rejection, Chess join/move, Feed reconnect and Place purchase/refresh. Confirm Omerta is unaffected.
6. Run security advisors. All public tables must have RLS, browser roles no table grants, and `atlantis_runtime` no schema/database CREATE privilege. Explicit server-only policies grant this login DML; it is not a browser credential.

The migration was exercised in a transaction and **rolled back** during development. Checks confirmed zero tables without RLS, zero browser table grants and required server privileges on players/Chess. This is not an applied live cutover or a successful provider sign-in.

## Configuration

Required: `ATLANTIS_DATABASE_URL`, a fresh `ATLANTIS_SESSION_SECRET` of at least 32 characters, `ATLANTIS_ORIGIN`, and either `ATLANTIS_PRIVATE_PASSWORD` or explicit `ATLANTIS_PUBLIC_RELEASE=true`. Keep secrets server-side. `ATLANTIS_EMBED_ALLOWED_ORIGINS` allows approved parents to embed, not to perform credentialed cross-origin API requests.

Steam uses `ATLANTIS_STEAM_API_KEY`. Google/Discord/Twitch use dedicated `ATLANTIS_*_CLIENT_ID` and `ATLANTIS_*_CLIENT_SECRET` variables. Register exact Atlantis callbacks. Incomplete providers stay disabled; inherited Omerta provider secrets are cleared by the runtime adapter.

Assign trusted moderator account IDs using comma-separated `ATLANTIS_CHAT_MODERATORS`, or manage `chat_moderators`. Display names never grant privileges.

## PG boundaries and operational work

The HTTP allowlist rejects adult, casino, random-item, wager, unsafe-media and generic coin-credit routes before their handlers. WebSocket messages are checked separately. Reviewed cosmetics are enforced server-side. Forbidden navigation and settings are unavailable through deep links too. Unused legacy tables/code remain for compatibility, not as enabled features.

Chat retains messages, reactions, history, DMs and moderation, but blocks posted links and unreviewed emote media. GIFs come only from the G-rated GIPHY picker with a server-issued ticket. The short blocked-term list is only a backstop, not semantic moderation. Avatars, profiles and Place pixels are user-generated: staff response procedures remain essential. Place has no separate moderator canvas; staff clean the shared canvas from the panel below. Do not describe this as an unsupervised children's service or certified child-safe network.

The standalone `apps/atlantis` server is retired. Do not upload its raw HTML or revert Railway to it after cutover. Neocities/Tumblr embeds are unchanged.

## Staff moderation panel

Site moderators and admins open `/admin/chat` in the same browser they use for Atlantis. It is not frameable and every API call re-checks the moderator role server-side. It never lists or accepts `#trade` or `#nsfw`, and adult access is always off.

- **Chat:** live feed with delete/restore, mutes and bans (site-wide for admins), bulk cleanup of a player's recent messages, the report queue, an audit log and (admins only) the blocked-word filter. Moderators cannot act on other staff.
- **Place:** look up who painted a pixel, clear an area up to 128×128, or remove a player's visible art from the last 24 hours to 30 days. Clears do not charge or refund anyone, keep receipts as history and are written to `place_moderation_audit`.

Before first use, apply `supabase/migrations/20261006210000_atlantis_staff_moderation.sql` to Atlantis only, with an administrator connection. Until then the panel loads but restore and Place actions report as unavailable. Assign moderators with `ATLANTIS_CHAT_MODERATORS` or `chat_moderators`.

## Verification

From the repository root:

```sh
npm run check
npm run test:atlantis
node support/atlantis-browser-check.cjs
```

The browser check requires Playwright and Edge; `QA_SCREENSHOTS` selects output location. Local API fixtures check guest/signed-in layout, chat, settings, Rewards, light/dark modes and mobile sizing. The HTTP check starts the real Express/WebSocket process with only database preflight substituted and the database deliberately unavailable. It verifies routing and controlled error behavior, not live identities or balances.

After every merge from `main`, repeat both suites and review new routes, cosmetics, guide content and games for PG eligibility. Unknown Omerta endpoints remain denied until reviewed.
