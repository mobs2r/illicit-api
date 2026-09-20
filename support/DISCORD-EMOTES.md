# Discord emoji integration

The chat picker now supports **application-owned custom emoji** for accounts
linked to Discord. To activate it, upload emojis to the same Discord application
used for OAuth, then configure `DISCORD_BOT_TOKEN` for that application on the
Omerta server. The token is used only server-side; the public chat payload
contains CDN URLs and names, never credentials. Responses are cached for five
minutes. Without a token, the Discord tab accurately shows `needs_setup`.

This does **not** grant access to every emoji in a linked user's Discord
servers. The existing OAuth login requests `identify` and `email`, not
`guilds`; a user's guild list also does not itself contain its emojis. Guild
emoji would need a separate consent flow and a bot in each participating guild,
plus a policy for role restrictions, revocation, and regional availability.
Do not use user-token automation or assume a Discord login implies Nitro or
external-guild emoji rights.

Steam, Twitch, and Kick keep their existing independent entitlement handling.
