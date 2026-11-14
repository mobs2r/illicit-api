# Illicit Corporation

This branch is the neutral entry point for the Illicit ecosystem. Its front page introduces the company, maps six non-adult platform services, and links to the two independent chat worlds. The public [Illicit Corporation static-site repository](https://github.com/mobs2r/illicit-page) publishes only these front-end assets at `https://mobs2r.github.io/illicit-page/`; the mmm.page widget remains a separate publishing step.

## Branches and deployments

| Branch | Purpose | Deployment |
| --- | --- | --- |
| `main` | Illicit Corporation information site and the future shared-platform template | Public static mirror on GitHub Pages; not yet embedded into mmm.page |
| `omerta` | Omerta Chat application and its current API runtime | Omerta Chat Railway service; source-branch switch must be deployed before `main` changes are merged |
| `atlantis` | Separate PG Atlantis Chat application | Atlantis Chat Railway service |

Feature branches should target the product they change. The open WalletConnect / crypto-donation / Resupply commerce work targets `omerta` until shared modules have been extracted and verified in both products. Do not merge a product branch wholesale into `main` or use `main` as an accidental release lane for either chat.

The history on `main` still contains the previous Omerta implementation, including the large `server.js`, assets, and tests. This first branch split changes the public front page and release direction **without pretending the API has already been extracted**. The next architectural step is to move truly shared contracts into modules and separate product-specific routes, migrations, and policy checks. Preserve the existing live deployments until those boundaries are proven.

## Local preview

The corporate front page is a standalone HTML document: open `index.html` directly to inspect the layout. A full local API run uses `npm install` and `npm start`; it requires the environment described in `.env.example`. Never put production API secrets, Supabase project refs, or third-party game files into git. Leave `LIBRARY_MINECRAFT_IMAGE_URL`, `LIBRARY_WEBFISHING_IMAGE_URL`, `WEBFISHING_BRIDGE_DLL_URL`, `WEBFISHING_CATALOG_URL`, `OMERTA_SUPABASE_PROJECT_REF`, and `ATLANTIS_SUPABASE_PROJECT_REF` empty unless you are pointing a private deployment at files you host yourself. The same asset keys can be set in `support/external-assets.json`; environment variables win. Empty values keep the process up: library images return 404 with a short explanation, the WEBFISHING zip is built without its DLL and says so in `INSTALL.md`, and the item catalog stays empty while startup logs that `WEBFISHING_CATALOG_URL` is unset. A configured DLL URL is fetched asynchronously, shared across concurrent downloads, and cached for 15 minutes. That fetch times out with HTTP 504 and any other failure returns HTTP 502. `WEBFISHING_BRIDGE_DLL_SHA256` is optional. Leave it empty to serve the DLL anyway; the process logs one warning that the file is not pinned. Set it to the DLL's sha256 hex digest to refuse, log, and skip caching when the downloaded bytes do not match. A configured catalog URL is loaded with retries at 1 second, 2 seconds, and 4 seconds, then refreshed every 10 minutes. If a later refresh fails, the last catalog that loaded stays in use.

Useful links:

- [Omerta Chat](https://omerta.chat/)
- [Atlantis Chat](https://ill.up.railway.app/)
- [Integration packages endpoint](https://illicit.up.railway.app/api/integrations/downloads)

Omerta and Atlantis remain separate worlds; following their links never transfers an identity, wallet, or balance.

## GitHub Pages and mmm.page

The private application repository's current GitHub plan does not support Pages. A separate public repository publishes only `index.html` and `manifest.webmanifest`, with no server code, migrations, or secrets. The Pages URL is `https://mobs2r.github.io/illicit-page/`. Keep the public repository synchronized when this source page changes.

When ready, paste [`support/mmm-corporation-embed.html`](support/mmm-corporation-embed.html) into an mmm.page HTML/embed block and verify the rendered height on desktop and mobile. The static corporate page contains no login or payment flow. Keep the Omerta and Atlantis embeds in their own branches; their OAuth and session origins are not interchangeable with the corporation site.

Age-gated integration notes live in `READEM.md`, separate from this public page.
