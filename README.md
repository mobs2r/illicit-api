# Illicit Corporation

This branch is the neutral entry point for the Illicit ecosystem. Its front page introduces the company, maps the platform, links to the two independent chat worlds, and offers a small public API link builder. The public [Illicit Corporation static-site repository](https://github.com/mobs2r/illicit-corporation-site) publishes only these front-end assets at `https://mobs2r.github.io/illicit-corporation-site/`; the mmm.page widget remains a separate publishing step.

## Branches and deployments

| Branch | Purpose | Deployment |
| --- | --- | --- |
| `main` | Illicit Corporation information site, developer entry point, and the future shared-platform template | Public static mirror on GitHub Pages; not yet embedded into mmm.page |
| `omerta` | Omerta Chat application and its current API runtime | Omerta Chat Railway service; source-branch switch must be deployed before `main` changes are merged |
| `atlantis` | Separate PG Atlantis Chat application | Atlantis Chat Railway service |

Feature branches should target the product they change. The open WalletConnect / crypto-donation / Resupply commerce work targets `omerta` until shared modules have been extracted and verified in both products. Do not merge a product branch wholesale into `main` or use `main` as an accidental release lane for either chat.

The history on `main` still contains the previous Omerta implementation, including the large `server.js`, assets, and tests. This first branch split changes the public front page and release direction **without pretending the API has already been extracted**. The next architectural step is to move truly shared contracts into modules and separate product-specific routes, migrations, and policy checks. Preserve the existing live deployments until those boundaries are proven.

## Local preview

The corporate front page is a standalone HTML document: open `index.html` directly to inspect the layout and public-link builder. A full local API run uses `npm install` and `npm start`; it requires the environment described in `.env.example`. Never put production API secrets into a browser or iframe.

Useful links:

- [Omerta Chat](https://omerta.chat/)
- [Atlantis Chat](https://ill.up.railway.app/)
- [Integration packages endpoint](https://illicit.up.railway.app/api/integrations/downloads)

The API link builder opens only public endpoints. Its Omerta and Atlantis base URLs are intentionally separate; selecting another world never transfers an identity, wallet, or balance.

## GitHub Pages and mmm.page

The private application repository's current GitHub plan does not support Pages. A separate public repository publishes only `index.html` and `manifest.webmanifest`, with no server code, migrations, or secrets. The Pages URL is `https://mobs2r.github.io/illicit-corporation-site/`. Keep the public repository synchronized when this source page changes.

When ready, paste [`support/mmm-corporation-embed.html`](support/mmm-corporation-embed.html) into an mmm.page HTML/embed block and verify the rendered height on desktop and mobile. The static corporate page contains no login or payment flow. Keep the Omerta and Atlantis embeds in their own branches; their OAuth and session origins are not interchangeable with the corporation site.
