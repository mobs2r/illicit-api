# Xwitter reports

Steam delivery and all lock/scoring behavior are unchanged. X DM reports and
public posts are independent opt-ins, both disabled by default. Enabling a
channel only admits future analyzed matches; no history is backfilled.

## Connect the bot

1. Configure the existing `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_CALLBACK_URL`
   on Omerta Chat in Railway. Use the same exact callback registered in the X
   Developer Console (normally `https://illicit.up.railway.app/auth/x/callback`).
2. Sign into Omerta Chat as an Illicit administrator. Open
   `/admin/chaster-strike/x` on that same origin.
3. Sign into **@ChasterStrike** on X, click **Connect @ChasterStrike**, and
   authorize the requested permissions. The callback rejects any other account.
   Normal X account linking remains read-only and never acquires bot powers.
4. Each recipient links their own X account in Omerta Chat and opts into
   **DM reports** in the extension. The wearer may separately opt into
   **Public posts**. A keyholder cannot publish a wearer's match.

The bot requests `users.read tweet.read tweet.write dm.read dm.write
media.write offline.access`. These are OAuth 2.0 user tokens, not the OAuth 1.0a
Access Token/Secret pair or an app-only bearer token in the developer dashboard.
X API access/credits and the recipient's DM permissions still apply. No tokens
need to be copied into Railway or exposed to a browser. The bot grant is stored
encrypted, refreshed with compare-and-swap, and removable on the setup page.

## Privacy and delivery

DM images use the existing Steam card renderer and current card privacy / live
Chaster visibility. Public images use the same renderer with a separately
allowlisted gameplay-only model: map, result, round score, K/D/A. They never
contain names, rank identifiers, lock actions, timers, freeze state, keyholder
information, roster, private links or session IDs. No private card capability
URL is sent to X; the server uploads PNG bytes directly.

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
