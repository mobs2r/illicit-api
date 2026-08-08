# Distribution and install destinations

The application publishes the current, reviewed integration files from the running Railway deployment at `https://illicit.page/?downloads`. The API manifest is available at `/api/integrations/downloads`, and each package URL is returned by that manifest. Packages are assembled from the checked-in files at request time, so the download page cannot silently serve an older archive than the deployed source.

Do not upload `server.js`, `.env`, database exports, OAuth secrets, `API_SECRET`, `SESSION_SECRET`, Steam publisher keys, or local build folders as game mods. Public client packages must never contain the server API key.

| Package | Best publishing destination | User install destination |
|---|---|---|
| mmm.page embed | The mmm.page Code Embed on the published `illicit.page` canvas | Replace the entire Code Embed with the downloaded HTML fragment, then publish the mmm.page site |
| WEBFISHING GDWeave | Thunderstore package or the on-site ZIP | Extract the included `ResupplyLocker` folder into `<WEBFISHING>/GDWeave/mods/` |
| Counter-Strike server kit | GitHub Release/source archive for server operators | Choose SourceMod, CounterStrikeSharp, or the trusted Node HTTP bridge; compile/install inside the server only |
| FiveM / RedM / alt:V | GitHub Release or server-resource archive | Put `illicit_economy` under the server's resources directory and enable it from server configuration |
| Project Zomboid | Steam Workshop for a polished release; on-site ZIP for testing | Put `IllicitEconomy` under the server's `Zomboid/mods/` directory and enable the mod |
| Minecraft | Hangar/Modrinth for compiled Paper releases; GitHub Release for source kits | Build the selected server-side adapter, then place the resulting plugin/mod on the server |
| Generic HTTP helpers | GitHub source or the on-site ZIP | Import the Lua or Node helper from a trusted server-side script |

## Release discipline

1. Run `npm run check` before publishing.
2. Build WEBFISHING from `support/integrations/webfishing_lure/gdweave/bridge` when its C# source changes.
3. Copy only the reviewed DLL to `support/integrations/webfishing_lure/gdweave/IllicitWebfishingBridge.dll`.
4. Do not commit `bridge/bin` or `bridge/obj`; they are local compiler output.
5. Verify the on-site manifest and download the package once from the deployed Railway URL.
6. For compiled marketplace uploads, attach the same reviewed artifacts to a tagged GitHub Release so users can verify provenance and roll back.

The download page deliberately labels source-only or live-server-unverified adapters as developer kits. A downloadable archive means the files are packaged consistently; it does not claim the target game's integration has passed a live-server test.
