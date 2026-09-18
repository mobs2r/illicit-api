# Arcade, profiles and room moderation polish

## User-facing changes

- Achievements have Iron, Bronze, Silver, Gold, Platinum and Diamond difficulty badges, tier filters and grouped claim-ready rows. The original achievement IDs, payouts and progress remain unchanged. Daily challenges retain their existing behavior.
- Roulette has a larger wheel, a separate number band and pockets sized for the equipped ball. Crash has one stateful Bet/Cash out button, a home-style grid, readable round states and a pending-request guard.
- Pool no longer assigns groups during a break or foul. An 8 on the break is spotted; a fouled 9 is spotted with ball in hand instead of losing the match. Cue placement respects the playable boundary, occupied balls and pockets; departing/tangential balls are not pulled back into pockets. This remains arcade pool, not a full called-pocket/push-out/three-foul tournament implementation.
- Live Chess matches ask the player to resign/cancel before leaving; spectator views do not lock navigation. Browser unload warnings are best-effort and cannot prevent force-closing a tab or process.
- Home no longer duplicates Edit profile. Share prefers canonical vanity links (`https://illicit.page/?id=mobs2r`); Atlantis uses its configured public origin or `https://ill.up.railway.app/`.
- Connection tiles show icons and handles. Private Google account labels omit the email domain without making private identities public. Appearance is cosmetic-only; Privacy remains authoritative for hidden data. Redundant profile/backpack settings have been consolidated without relaxing existing privacy.

## Moderation model

The chat Rooms button opens stream-room selection. Verified linked Twitch/Kick identities can open one local room per provider account, automatically owned by that account. Atlantis permits Twitch only. These are Omerta/Atlantis rooms: this update does **not** implement a two-way Twitch/Kick chat relay or send moderation commands to those services.

The same button shows Moderation or Admin when the server grants that capability. Moderators can choose a message, supply a reason, hide it, apply a timed restriction/permanent ban, and remove restrictions. A hidden message is retained for audit rather than irreversibly deleted.

- Admin authority comes from `players.is_admin`; existing global capability flags are honored independently. Existing `ATLANTIS_CHAT_MODERATORS` configuration remains staff-only, never admin or proof of age.
- Stream-room authority is derived from the authenticated account and exact currently linked provider identity. Username/display-name matches, client flags, and user-editable metadata never grant permission. Disconnecting invalidates room ownership/availability.
- Room owners cannot moderate public site channels, other streamers' rooms, official staff, themselves or DMs. Only administrators can issue/remove site-wide chat restrictions.
- Restrictions cover new messages, edits and reactions. A concurrent edit cannot restore a moderated message. All moderation mutations and audit records share a transaction.
- The three new tables and the two legacy role/ban tables have RLS enabled with direct PUBLIC/anon/authenticated access revoked. Server access is intentional; no permissive Data API policy is added.

## Database and account setup

`20260913150957_chat_room_moderation.sql` records the additive schema. The same idempotent schema is checked during auth-schema initialization. Applied and verified on both Omerta and Atlantis on 2026-09-13; no manual continued-dev SQL is needed for this update.

The pre-existing Omerta account with UID 1, vanity `mobs2r`, and its exact established account ID was granted `is_admin=true` and read back successfully. No other account was promoted. Age-verification records were not altered; admin and 18+ verification remain independent.

Supabase advisors report the expected informational “RLS enabled, no policy” notice for server-only tables, whose Data API privileges are revoked. See [the Supabase explanation](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy). Other pre-existing database advisories are outside this update.

## Adult-connection safety pass (Omerta only)

No adult content, device-control actions or remote Chaster lock mutations were triggered in development/testing. Atlantis still rejects the corresponding routes and NSFW channels.

- Chaster remains an explicit, age-gated OAuth connection. Existing consent-before-action and disconnect-without-remote-state-change behavior was regression-tested. There was no saved Chaster OAuth grant on the `mobs2r` account at the time of inspection; that account still needs to connect Chaster through the verified adult-session flow before live use.
- Lovense/PiShock entries are explicitly unverified **profile links**, not verified device sessions. URLs require exact HTTPS provider hosts and reject credentials, unusual ports, query tokens and fragments. This pass does not add device control.
- e621 verifies a matching account identity, forbids credential-bearing redirect following, masks/clears the one-use key and never stores it. Stale link/display/unlink responses cannot attach data to a different signed-in account.
- Admin status never fabricates provider age verification or bypasses a fresh adult-session proof.

References consulted: [Chaster OAuth](https://docs.chaster.app/api/public-api/oauth-2/), [Chaster scopes](https://docs.chaster.app/api/reference/scopes/), [Lovense user authorization](https://developer.lovense.com/docs/remote/open-api/user/client-api), [WPA rules](https://www.wpapool.com/wp-content/uploads/2026/01/2026.01.02-WPA-Rules.pdf), [Supabase security](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Validation

Automated checks include the full existing package check, focused arcade/rewards/profile regressions, adversarial role/room/DM/staff/transaction tests, stale-session UI tests, and adult-connection credential tests. Browser fixtures cover wide, tablet, mobile, short-height and light/dark layouts without live wagers, moderation or external provider actions. Atlantis additionally runs its actual branded HTTP/WebSocket and isolated deployment-package checks.
