# Xwitter reports

Lock/scoring behavior is unchanged. Steam delivery and X DMs continue to honor
the current card privacy setting. X DM reports and public posts are independent
opt-ins, both disabled by default. Enabling a channel only admits future
analyzed matches; no history is backfilled.

## Bot setup is closed

The temporary operator setup page, script, connect/disconnect/status APIs and
bot-specific authorization callbacks now return 404, including for admins.
The existing encrypted bot connection and background refresh remain intact.
Reconnecting requires deliberately restoring a reviewed operator flow; there
is no public setup page or switch to turn it back on accidentally.
Steam bot token generation is an operator-only local CLI, not a hosted page.
Normal Steam/X account linking for users remains available and read-only.

Each recipient links their own X account in Omerta Chat and opts into
**DM reports** in the extension. The wearer may separately opt into
**Public posts**. A keyholder cannot publish a wearer's match.
The extension's Link button opens the Omerta Connections page and focuses the
X provider; it does not start authorization without another deliberate click.
An extension-only Chaster account may resolve that X identity through the exact
Steam account verified in both Chaster-Strike and Omerta; usernames are never
used as ownership evidence.

The bot requests `users.read tweet.read tweet.write dm.read dm.write
media.write offline.access`. These are OAuth 2.0 user tokens, not the OAuth 1.0a
Access Token/Secret pair or an app-only bearer token in the developer dashboard.
X API access/credits and the recipient's DM permissions still apply. No tokens
need to be copied into Railway or exposed to a browser. The bot grant is stored
encrypted and refreshed with compare-and-swap. Operator-side changes must not
delete or revoke it unless a disconnect is explicitly requested.

## Privacy and delivery

DM images use the existing Steam card renderer and current card privacy / live
Chaster visibility. Public images are a separate, explicit wearer opt-in and
always use the full Steam-style card: live Chaster wearer and keyholder names,
rank, map, result, round score, K/D/A and confirmed relief. The renderer reads
only its bounded display fields, so demo rosters, Steam IDs, session IDs,
credentials and arbitrary payload fields are not included. No private card
capability URL is sent to X; the server uploads PNG bytes directly.

Preferences bind to the exact current X ID and Chaster actor. Unlinking/replacing
that X identity invalidates delivery. Live session membership and wearer Steam
identity are checked again before sending. Opt-out cancels queued work. Public
posts deduplicate per analysis; uncertain final writes are terminal `unknown`,
never blindly resent. Upload failures before publication may retry with limits.
Disconnecting the bot prevents sending but does not delete previously delivered
DMs or published posts from X.

Run `npm run check:x-reports`. New server-only tables are provisioned by the
existing auth schema startup path from `x-schema.sql`, with RLS and no grants to
PUBLIC, anon or authenticated. These endpoints never execute a Chaster action.

## Commands

The X bot accepts the same `!` commands as the Steam bot. Parsing lives in
`services/cs2-demo-resolver/command-parse.js`. Replies are produced by
`support/chasterstrike/commands.js`, the same `answer()` path Steam polling uses.
X does not keep a second copy of match, privacy, or settings rules.

Inbound traffic is polled about every 30 seconds from the Omerta process. There
is no Account Activity webhook. Each pass reads one page of new direct messages
(`GET /2/dm_events`) and one page of mentions (`GET /2/users/:id/mentions`),
using the bot's stored user token. A burst of more than 50 events in a channel
can leave the oldest of that page unread. Events older than five minutes are
ignored. Each X account can run 6 commands per minute. The same event is never
answered twice.

Direct messages are the private channel, equivalent to a Steam friend message.
Mentions and public replies are accepted too, but match details, playercards,
settings confirmations, and feedback are answered in a DM. The public reply
only says that the detail was sent privately. `!help`, `!ping`, and `!links`
may be posted in the thread. Long public replies are split into a thread of
280-character posts. Playercard images are uploaded to X as bytes; the private
card URL is never placed in a post or DM.

`!feedback` from a public mention is refused so the message is not copied into
a reply. Sent in a DM, it is stored in `chasterstrike_x_feedback` and, when
`CHASTERSTRIKE_X_FEEDBACK_USER_ID` is a numeric X user id, forwarded to that
account. The same 5-minute / 5-per-day / 25-per-10-minutes limits as Steam apply.
The Steam bot still delivers feedback to its Steam developer friend; X cannot
write into that Steam inbox.

Commands run only when Chaster-Strike automation is enabled and the encrypted
bot grant is connected. `X_CLIENT_ID` (or `X_OAUTH_CLIENT_ID`) and
`X_CLIENT_SECRET` (or `X_OAUTH_CLIENT_SECRET`) have to be present so the grant
can refresh. The bot user token itself is not an environment variable. The X
app must allow user-context reads of mentions and DMs plus tweet and DM writes
and media upload. X's free tier does not include those reads; Basic or an
equivalent pay-per-use credit balance is required. A 429 or a tier error backs
off instead of retrying the same command, so a setting change cannot apply twice.

The retired operator setup page is still a 404. If `chasterstrike_x_bot` has no
row, or the stored grant loses `dm.read` / `tweet.read`, inbound commands cannot
start until a reviewed connect flow is restored. User account linking is unchanged.
