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
