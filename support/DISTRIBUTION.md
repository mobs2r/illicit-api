# ResupplyLocker distribution and install destinations

The application publishes the reviewed ResupplyLocker integration files from the running Railway deployment at `https://illicit.page/?downloads`. The API manifest is available at `/api/integrations/downloads`, and every package URL is returned by that manifest. Archives are assembled from checked-in files at request time, so the download page cannot silently serve an older build than the deployed source.

ResupplyLocker is the distribution name for the suite. Illicit remains the API and shared economy it connects to. Every public artifact is deliberately limited to one target and one runtime: users never need to remove Forge files from a Fabric download, Lua from a Node download, or RedM from a FiveM resource.

Do not upload `server.js`, `.env`, database exports, OAuth secrets, `API_SECRET`, `SESSION_SECRET`, Steam publisher keys, or local build folders as game mods. Public client packages must never contain the server API key.

| ResupplyLocker package | Best publishing destination | User install destination |
|---|---|---|
| mmm.page | The Code Embed on the published `illicit.page` mmm.page canvas | Replace the entire Code Embed with the downloaded HTML fragment, then publish |
| Neocities | A free Neocities site profile and `index.html` | Rename the downloaded HTML to `index.html`, replace the starter page, and add the exact site origin to `EMBED_ALLOWED_ORIGINS` |
| Tumblr | A visible Tumblr blog with Custom Theme enabled | Paste the complete HTML into Edit Theme → Edit HTML, then add the exact blog origin to `EMBED_ALLOWED_ORIGINS` |
| GitHub Pages | A public repository branch/root or `/docs` publishing source | Publish the HTML as `index.html`; allow the `https://<owner>.github.io` origin without the repository path |
| Cloudflare Pages | A Direct Upload folder or no-build Git project | Publish the HTML as `index.html`, then allow the exact production `pages.dev` origin |
| Hot Page | A free Hot Page site and its root page | Use the Hot Page document/editor for the relay, publish, then allow the exact `https://<site>.hot.page` origin |
| Generic static host | Any HTTPS host that permits inline JavaScript and cross-origin iframes | Publish as `index.html` and add its exact origin to `EMBED_ALLOWED_ORIGINS` |
| WEBFISHING · GDWeave | Thunderstore or the on-site ZIP | Extract `ResupplyLocker` into `<WEBFISHING>/GDWeave/mods/` |
| Counter-Strike · SourceMod | AlliedModders/source release or GitHub Release | Compile the `.sp`, then install the resulting plugin on the SourceMod server |
| Counter-Strike 2 · CounterStrikeSharp | GitHub Release/source archive | Build against the server's CounterStrikeSharp version, then install the compiled plugin |
| Counter-Strike · Node | GitHub Release or private server tooling repository | Run beside the trusted game server with secrets in environment/configuration |
| FiveM | GitHub Release or Cfx.re resource distribution | Put `ResupplyLocker` in the FiveM resources folder and add `ensure ResupplyLocker` |
| RedM | GitHub Release or Cfx.re resource distribution | Put `ResupplyLocker` in the RedM resources folder and add `ensure ResupplyLocker` |
| alt:V | GitHub Release or alt:V resource distribution | Put `ResupplyLocker` in the alt:V resources folder and enable it |
| Project Zomboid | Steam Workshop for a polished release; on-site ZIP for testing | Put `ResupplyLocker` under the server's `Zomboid/mods/` directory |
| Minecraft · Paper + Vault | Hangar or Modrinth after compiling a JAR | Build the Maven project, then place the JAR in the Paper server's `plugins` directory |
| Minecraft · Fabric | Modrinth or CurseForge after building a Fabric server-mod JAR | Integrate the helper into a Fabric server-mod project; do not install it as a Forge mod |
| Minecraft · Forge / NeoForge | CurseForge or Modrinth after building a loader-specific JAR | Integrate the helper into a Forge/NeoForge server-mod project; do not install it as Fabric |
| Minecraft · Bedrock Proxy | GitHub Release or private server tooling repository | Run the Node bridge beside the Bedrock server/proxy, never in a client add-on |
| Generic Lua HTTP | GitHub source or on-site ZIP | Import the Lua helper from trusted server-side code |
| Generic Node HTTP | npm/private server tooling repository or on-site ZIP | Import the Node helper from a trusted server process |

## Release discipline

1. Run `npm run check` before publishing.
2. Build WEBFISHING from `support/integrations/webfishing_lure/gdweave/bridge` when its C# source changes.
3. Upload only the reviewed DLL to the external file host and set `WEBFISHING_BRIDGE_DLL_URL`. Do not commit `IllicitWebfishingBridge.dll`.
4. Do not commit `bridge/bin`, `bridge/obj`, or `catalog.json`; compiler output and the generated WEBFISHING catalog stay outside git. Set `WEBFISHING_CATALOG_URL` after uploading a reviewed catalog.
5. Verify the on-site manifest and download every changed package once from the deployed Railway URL.
6. Verify every HTML relay forwards `?art`, `?arcade=typing`, `?id=1`, and hash routes without losing a GitHub project-site pathname.
7. Confirm each ZIP contains only `ResupplyLocker/INSTALL.md` and the files for the runtime named in its filename.
8. For marketplace uploads, attach the same reviewed artifacts to a tagged GitHub Release so users can verify provenance and roll back.

Detailed setup and iframe-origin isolation are documented in [`EMBED-LAYERS.md`](EMBED-LAYERS.md).

The download page labels source-only or live-server-unverified adapters as developer or test kits. A downloadable archive means its boundary and contents are deterministic; it does not claim the target integration has passed a live-server test.
