# Omerta Chat bot

Chaster-Strike on Omerta Chat uses the same `!` commands as the Steam, X, and Discord bots. Parsing lives in `services/cs2-demo-resolver/command-parse.js`. Replies come from `support/chasterstrike/commands.js`, the same `answer()` path. The shared `CHASTERSTRIKE_CMD_*` limits apply. Mutes live in this process; a restart clears them, and this process does not share mute state with Steam, X, or Discord.

The worker starts only when `CHASTERSTRIKE_OMERTA` is `true`, `1`, `yes`, or `on`, and Chaster-Strike automation is already configured (resolver URL and token, plus the extension client id and API token). The default is off, so a deploy does not read the bot inbox or reply. The extension status card reads `chasterstrike_omerta_bot`. It does not call Omerta Chat to decide Connected or Health.

Atlantis Chat does not load this worker. `PRODUCT_PROFILE=atlantis` skips the bot module entirely.

## Create the bot account

Bot accounts are players with `is_bot` set. Only an administrator (`players.is_admin`) can create one. There is no public signup.

1. Apply `supabase/migrations/20261017120000_chat_bots.sql` in the Supabase SQL editor. The API also applies that file on boot, but run it yourself so the tables and row-level security exist before the first request. The tables revoke `anon` and `authenticated`. The API connects as the database owner.
2. Sign in to Omerta as an administrator.
3. Create the bot. The response includes a token once. Store it somewhere safe; the database keeps only its SHA-256 hash.

```bash
curl -s -X POST "$ORIGIN/api/admin/chat/bots" \
  -H "Authorization: Bearer $ADMIN_SESSION" \
  -H "Content-Type: application/json" \
  -d '{"slug":"chasterstrike","displayName":"Chaster-Strike"}'
```

The account id is `chatbot:chasterstrike`. The profile name is Chaster-Strike. Chat shows a BOT badge on that account. The account is hidden from the leaderboard and is not an administrator.

4. Set `CHASTERSTRIKE_OMERTA=true` on the Railway service and redeploy. Optional: `CHASTERSTRIKE_OMERTA_FEEDBACK_ACCOUNT` is an Omerta account id that receives `!feedback` by DM, and only if that account has already messaged the bot. Feedback is stored either way. `CHAT_BOT_SENDS_PER_MINUTE` (default 20) and `CHAT_BOT_SENDS_PER_DAY` (default 400) limit every bot, including this one.

Rotate the token with `POST /api/admin/chat/bots/BOT_ID/token`. Disable the account with `POST /api/admin/chat/bots/BOT_ID/enabled` and `{"enabled":false}`. List bots with `GET /api/admin/chat/bots`. The list shows the token prefix, never the token or the hash.

The in-process worker does not need the token. The token is the credential for another program that wants to run a bot later:

- `GET /api/chat/bots/inbox?after=EVENT_ID` with `Authorization: Bearer omb_...` and the `inbox` scope.
- `POST /api/chat/bots/messages` with the `send` scope. Body: `recipientAccountId`, `body`, and for a channel reply `channel` plus `mentionMessageId`.

A direct message is refused unless that person has already DMed the bot or mentioned it. A channel post is refused unless it answers one of those mentions. Mentions use `@chasterstrike`. A mention inside someone else's DM is ignored.

## Who can use commands

The sender's Omerta account is the identity. A Steam id on that account, or a linked Steam identity, is what `answer()` uses. The 18+ check is `accountHasAdultAccess`: an approved age verification, or self-attestation where Omerta already allows it. There is no browser adult-session header on a chat command, so the stored account record is the gate. This is the same record Omerta uses before it will link Chaster.

Under-18 and unverified accounts get one neutral sentence and no lock, rank, card, or Chaster text. The command is not passed to `answer()`.

## Where each command is answered

Direct messages are the private channel. A public or group channel, including #general, #trade, #nsfw, and stream rooms, never receives lock details.

| Command | Omerta behavior |
| --- | --- |
| `!ping` | Public for a verified adult. Works before Steam is linked. |
| `!help`, `!commands`, `!links` | DM. A channel mention gets an acknowledgement only. |
| `!status`, `!last`, `!card`, `!match`, `!matches`, `!history` | DM. |
| `!result`, `!rank`, `!stats`, `!queue`, `!settings` | DM. |
| `!cards`, `!private`, and the other toggles | DM. Keyholder rules still follow the shared permission checks. |
| `!mode`, `!modes`, `!rules`, `!task` | DM. |
| `!feedback` | DM only. A channel attempt is refused without copying the message. Stored in `chasterstrike_omerta_feedback`. Same 5-minute, 5-per-day, and 25-per-10-minutes limits as Steam. |

Omerta chat rejects external links, so a reply that would have contained a URL is sent without that URL. The private playercard URL is never sent. Playercard images are not uploaded into chat; the DM says the card is in the extension.

A muted or duplicate `!` command gets no reply. Abuse lines are `Chaster-Strike abuse reason=... actor=...` with no message body. The same chat message is never answered twice.

The Chaster-Strike extension does not link to Omerta Chat from this bot. The footer Omerta Chat button remains the only one.
