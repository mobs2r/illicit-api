# Discord bot

The Discord bot accepts the same `!` commands as the Steam bot and the X bot.
Parsing lives in `services/cs2-demo-resolver/command-parse.js`. Replies come from
`support/chasterstrike/commands.js`, the same `answer()` path Steam and X use.
Discord does not keep a second copy of match, privacy, or settings rules.

Slash commands (`/status`, `/last`, `/help`, and the rest listed below) call
that same parser. `!card`, `!history`, and `!commands` still work as message
aliases. Slash uses the canonical names `/last`, `/matches`, and `/help`.

The gateway starts only when `CHASTERSTRIKE_DISCORD` is `true`, `1`, `yes`, or
`on`, and Chaster-Strike automation is enabled. The default is off, so a deploy
does not connect to Discord, register commands, or reply. The bot token is an
environment variable. It is not stored in git or in the database. The extension
status card reads `chasterstrike_discord_bot`, which keeps the application id,
bot user id, username, connection flag, intents, and the last heartbeat. It
does not call Discord to decide Connected or Health.

## Create the application

1. Open <https://discord.com/developers/applications> and create an application.
   Name it Chaster-Strike. This is a different application from the Omerta
   login and emoji bot. Do not put its token in `DISCORD_BOT_TOKEN`.
2. Open **Bot** and create the bot. Reset the token and store it as
   `CHASTERSTRIKE_DISCORD_BOT_TOKEN`. Copy the **Application ID** to
   `CHASTERSTRIKE_DISCORD_APPLICATION_ID`.
3. Under **Privileged Gateway Intents**, turn on **Message Content Intent**.
   Leave **Server Members Intent** and **Presence Intent** off. Without Message
   Content, `!` commands arrive empty and are ignored. Slash commands still work.
4. The gateway requests intents `37376`: guild messages (`512`), direct
   messages (`4096`), and message content (`32768`).
5. Open **OAuth2 → URL Generator**. Select the scopes `bot` and
   `applications.commands`. Select these permissions: View Channels, Send
   Messages, Embed Links, Attach Files, and Read Message History. The
   permission integer is `117760`.
6. Invite URL, replacing the application id:

   `https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&permissions=117760&scope=bot%20applications.commands`

   Open that URL, choose a server, and authorize the bot. Direct messages work
   once a person messages the bot or shares a server with it.
7. Open **OAuth2**. Copy the client secret to
   `CHASTERSTRIKE_DISCORD_CLIENT_SECRET`. This secret is not
   `DISCORD_CLIENT_SECRET` and it is not the bot token. Do not put it in
   `DISCORD_BOT_TOKEN` or `CHASTERSTRIKE_DISCORD_BOT_TOKEN`.
8. Under **OAuth2 → Redirects**, add the API callback. Set the same value as
   `CHASTERSTRIKE_DISCORD_REDIRECT_URI`. It must be the API origin plus
   `/auth/chasterstrike/discord/callback`, for example
   `https://illicit.up.railway.app/auth/chasterstrike/discord/callback`.
   Do not register `https://omerta.chat`. The Link Discord button only starts
   when the application id, client secret, and redirect URI are all set, and
   the redirect host is not `omerta.chat`.
9. Set `CHASTERSTRIKE_DISCORD=true` on the server and restart. Optional:
   `CHASTERSTRIKE_DISCORD_FEEDBACK_USER_ID` is a Discord user snowflake that
   receives `!feedback` by DM. Feedback is stored either way.

Users link Discord inside Chaster-Strike. Settings shows **Link Discord**,
which opens Discord's authorize page for this application with the `identify`
scope. The callback stores the Discord snowflake on
`chasterstrike_discord_links` next to the Steam id already connected in the
extension. It does not open Omerta Chat and it does not write an Omerta
`auth_identities` row. Usernames are not treated as ownership. One Discord
account maps to one Steam id. Linking the same Steam account again replaces
the previous Discord id. A Discord account already stored for a different
Steam id is refused.

The bot reads that table first. A row there is enough to answer, because the
link was created from a Chaster extension session. If there is no row, the bot
still accepts a Discord id that was linked earlier on exactly one Omerta
account, then that account's Steam identity. That older path still requires
the account's existing 18+ record (`accountHasAdultAccess`: an approved age
verification, or self-attestation where that is already allowed). A Discord
command has no browser adult-session header, so the stored account check is
the gate for those older links. The reply does not include an Omerta Chat URL.
Omerta's own Chaster connection stays 18+ gated separately and is unchanged.
Two linked accounts, a banned account, or no link gets the in-app link
instructions and no match data.

## Where each command is answered

Direct messages are the private channel, the same role as a Steam friend
message. In a server, the bot answers only in an age-restricted (NSFW)
channel. Threads use the parent channel's age-restriction flag. Other
channels get a short notice and no lock details. Group DMs are ignored.

`/help`, `/ping`, and `/links` (and the `!` forms, including `!commands`) may
be posted in an age-restricted channel. Everything else is private:

| Command | Discord behavior |
| --- | --- |
| `!help`, `!commands`, `/help` | Public in an age-restricted channel. Full text in a DM. |
| `!ping`, `/ping` | Public in an age-restricted channel. Works before linking. |
| `!links`, `/links` | Public in an age-restricted channel. Works before linking. |
| `!status`, `/status` | DM. Connections, queue, and processing. |
| `!last`, `!card`, `/last` | DM, as a playercard image. Optional pet name, for example `/last pet:mobs2r`. |
| `!match 1`–`5`, `/match` | DM, as a playercard image. |
| `!matches`, `!history`, `/matches` | DM. Five recent matches. |
| `!result`, `/result` | DM. Result and confirmed time change. |
| `!rank`, `/rank` | DM. Recorded ranks. |
| `!stats`, `/stats` | DM. Recent stats. |
| `!queue`, `/queue` | DM. Processing and retries. |
| `!settings`, `/settings show` | DM. Card and privacy preferences. |
| `!cards`, `!private`, `!performance`, and the rule toggles | DM. `/settings` has the same toggles. Keyholder rules still follow the shared permission checks. |
| `!mode`, `/mode` | DM. Premier, competitive, or wingman. |
| `!modes`, `/modes` | DM. Enabled modes. |
| `!rules`, `/rules` | DM. Current rules. |
| `!task`, `/task` | DM. Daily task. |
| `!feedback`, `/feedback` | DM only. A server or channel attempt is refused without copying the message. Stored in `chasterstrike_discord_feedback`. Same 5-minute, 5-per-day, and 25-per-10-minutes limits as Steam. |

A channel or slash command that needs a private answer is sent by DM. The
channel only gets "Sent in a DM so the details stay private." Slash
acknowledgements that are not the public three are ephemeral, so the channel
does not show lock time, cards, ranks, or settings. If Discord refuses the DM,
the bot says so and does not post the details. Playercard images are uploaded
as PNG bytes. The private card URL is never sent.

Denied `!` commands stay silent, matching Steam and X. Discord requires a
response to a slash command, so a denied slash command gets a short ephemeral
wait notice instead of the interaction failing. That notice does not include
the command text.

`CHASTERSTRIKE_CMD_*` is the shared abuse guard. Defaults are in `.env.example`.
A muted or duplicate `!` command gets no reply. The same limits apply to
Discord user ids. Mutes live in this process; a restart clears them, and the
Discord process does not share mute state with Steam or X. Abuse lines are
`Chaster-Strike abuse reason=... actor=...` with no message body. The same
Discord event id is never answered twice.

What Discord cannot share with Steam: feedback cannot be written into the
Steam developer inbox. Set `CHASTERSTRIKE_DISCORD_FEEDBACK_USER_ID` to forward
it to a Discord account. Public match posts are not part of this bot. X posts
stay on the X switches.
