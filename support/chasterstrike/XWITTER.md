# Xwitter reports

Lock/scoring behavior is unchanged. Steam delivery still honors the current card
privacy setting. Public X posts are an explicit wearer opt-in and stay off
until enabled. Automatic DM reports are off: the bot does not send match-card
DMs. The DM switch in the extension is disabled and labeled coming soon.
Enabling public posts only admits future analyzed matches; no history is
backfilled. A public post is plain text plus the uploaded card image, with no
URL in the text. A post that contains a URL costs about $0.20; a post without
one costs about $0.015.

## Bot setup is closed

The temporary operator setup page, script, connect/disconnect/status APIs and
bot-specific authorization callbacks now return 404, including for admins.
The existing encrypted bot connection and background refresh remain intact.
Reconnecting requires deliberately restoring a reviewed operator flow; there
is no public setup page or switch to turn it back on accidentally.
Steam bot token generation is an operator-only local CLI, not a hosted page.
Normal Steam/X account linking for users remains available and read-only.

Each recipient links their own X account in Omerta Chat. The wearer may opt
into **Public posts**. The **DM reports** switch is shown but disabled, with
"(Coming soon!)" beside it, and the server will not store it as on. A
keyholder cannot publish a wearer's match.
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

Inbound command polling and DM replies run only when `CHASTERSTRIKE_X_INBOX`
is `true`, `1`, `yes`, or `on`. The default is off, so a deploy does not read
mentions or DMs and does not reply in DMs. Public match posts run only when
`CHASTERSTRIKE_X_POSTS` is set the same way. The default is off. While it is
off, the report ticker clears `public_enabled`, cancels queued and preparing
public deliveries, and does not upload media, call `/users/me`, or post.
Saving settings stores public posts as off even if a client sends
`public: true`. There is no Account Activity webhook. When the inbox flag is on, a
timer wakes every 15 seconds and calls X only when a read is due.
While new events are arriving the gap is `CHASTERSTRIKE_X_POLL_SECONDS`
(default 60, allowed 15–3600). After a pass with no id newer than the saved
cursor, the wait doubles from twice that interval up to
`CHASTERSTRIKE_X_POLL_IDLE_SECONDS` (default 300). A 429 waits 15 minutes, an
auth or tier error waits 30 minutes, and any other read error waits 60 seconds.

Each channel stores `since_id` in `chasterstrike_x_cursors`, and that row
survives a restart. The cursor is the highest id on the page, including when
DM responses omit `meta.newest_id`. The next read sends `since_id` and does
not answer an id at or below the cursor. An empty caught-up page returns no
resources, so it is not billed. The first read, and every later read while
`since_id` is filtering, asks for 10 events. If that page is full of ids newer
than the cursor, one extra page of up to 50 is read and then pagination stops.
A burst of more than 60 new events in one interval can leave the oldest of
that burst unread. With no saved cursor the bot does not follow the next page,
so a restart cannot walk the historical inbox. If `since_id` comes back with
ids that were already seen, later DM reads ask for 1 event and mention reads
ask for 5 (the mentions minimum), and older pages are not followed. If X
rejects `since_id` on DM reads, that process stops sending it and reads one DM
event at a time. Mention reads always send `since_id`.

X bills each returned resource. At about $0.001 per mention read, $0.01 per DM
event read, and $0.015 per DM send or public reply, a quiet bot whose
`since_id` is honored costs $0/day in reads. A direct-message command is about
$0.035: the inbound event, the DM reply, and one later read of the bot's own
echo. A mention answered in private is about $0.041. A short public `!help`,
`!ping`, or `!links` is about $0.016. Twenty DM commands a day are about $0.70;
two hundred are about $7. If DM `since_id` cannot be used, the idle fallback
rereads one already-seen DM event about every five minutes, about $2.88/day.
If mention `since_id` is ignored the same way, five already-seen mentions are
about $1.44/day. `/users/me` and media upload for a playercard are billed
separately from those three rates. A public post that contains a URL is about
$0.20 instead of $0.015, so public captions and public command replies have
URLs removed before they are sent. None of the inbox costs apply while
`CHASTERSTRIKE_X_INBOX` is off, and none of the public-post costs apply while
`CHASTERSTRIKE_X_POSTS` is off. The extension status card reads the stored bot
grant and those two flags. It does not call X to decide Connected, Inbox,
Posts, or Health.

Events older than five minutes, or more than 30 seconds in the future, are
ignored. That window is unchanged. Six commands a minute was not enough on its
own: an unknown `!` used to get a help reply, and six different commands in the
same second could each spend a paid reply. Steam and X now share
`services/cs2-demo-resolver/command-guard.js`. A denied command is not answered.
On X the cursor still moves past it, so the drop is not read again.

Defaults, all overridable with the `CHASTERSTRIKE_CMD_*` variables in
`.env.example`:

- 6 accepted commands per account per minute.
- 3 seconds between accepted commands from one account. A faster follow-up is
  dropped and is not a strike. Set `CHASTERSTRIKE_CMD_COOLDOWN_MS=0` to disable.
- 40 accepted commands per account per 24 hours. Further commands are dropped.
  Every 10th overflow is a strike.
- The same normalized command inside 2 minutes is a strike and gets no reply.
  Set `CHASTERSTRIKE_CMD_DUPLICATE_MS=0` to disable.
- An unknown or oversized `!` command is dropped with no reply and is a strike.
  Plain chat that does not start with `!` is ignored and is not a strike.
- 3 strikes inside an hour mute the account for 5 minutes, then 30 minutes,
  then 6 hours. Strikes clear when a mute starts. Five more commands during a
  mute raise one step and restart that timer.
- 30 accepted commands per minute across every account. Extra ones are dropped
  and are not strikes.
- 60 command attempts in 10 minutes, including rejects, open a 10-minute
  circuit breaker. Replies pause. On X, inbox reads pause too, so a flood
  cannot keep paying for mentions and DMs.

Mutes and counters live in memory for that process. A restart clears them, and
the Steam process does not share them with the X process. Abuse lines go to
the process log as `Chaster-Strike abuse reason=... actor=...` with no message
body. The same event is never answered twice.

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
