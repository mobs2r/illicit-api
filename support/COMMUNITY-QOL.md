# Community update

The Community selector switches between the player leaderboard and the Steam-only B1 directory. Ranking is a single selector instead of a row of sort tabs. B1 scans retry transient Steam errors with smaller pages, coalesce simultaneous page requests, validate cursor progress, and preserve previous counts on failed or incomplete scans.

Chat can fill the existing application window using the button beside Pop out. Navigating to another section restores the same chat instance to its dock. Drafts and connection state are not recreated.

Safety beside a chat message provides blocking and reporting. A block hides the author's messages for the blocker and rejects direct messages, DM edits, and reactions between the accounts. Public profiles remain public. Safety in the channel bar manages blocks. Site moderators also receive the private report queue; room ownership alone does not grant access. Each reporter/target pair has a database uniqueness constraint, including after a report is resolved. Reports never automatically sanction the target.

## Deployment

Apply `20260927171214_chat_user_safety.sql` before starting the new server. Browser database roles have no table or sequence access. The server handles authenticated access. Atlantis additionally requires its dedicated `atlantis_community_server_access` migration for its restricted server login. Do not merge Omerta into Atlantis or main.

## Calling is pending

Managed LiveKit was selected, but this release does not implement or enable voice/video. The future Omerta integration requires `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` stored only as server variables, followed by two-client call and disconnect tests. No purchase or LiveKit project creation has been performed. Explicit consent, leave controls, blocking enforcement, and server-verified adult video access are required before release. Atlantis must not receive media code, routes, credentials, or permissions.

## Verification

- `node --test support/chat-safety.test.js`
- `node support/community-qol-browser-check.cjs` with Playwright available
- `npm run check`

The browser test covers desktop/mobile window chat, dock restoration, leaderboard switching, blocking, unblocking, reporting, and the already-reported state. Live Steam checks on 2026-09-27 counted 108 B1 for DUSTYLE across five inventory pages and 101 for VirtualCoins across two. These are point-in-time observations, not hardcoded balances.
