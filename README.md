# Illicit Corporation

This branch is the neutral entry point for the Illicit ecosystem. Its front page introduces the company, maps the platform, links to the two independent chat worlds, and offers a small public API link builder. It is designed to fit a future `illicit.page` mmm.page widget, but publishing that widget is a separate step.

## Branches and deployments

| Branch | Purpose | Deployment |
| --- | --- | --- |
| `main` | Illicit Corporation information site, developer entry point, and the future shared-platform template | Not yet attached to a public corporate service or mmm.page widget |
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

## Publishing later on mmm.page

The corporate page is not the mmm.page embed yet. When its hosting origin is ready, use a small responsive iframe relay with exact-origin route messages, then add the published origin to the server's frame-ancestor allowlist. Keep the Omerta and Atlantis embed snippets in their own branches; their OAuth and session origins are not interchangeable with the corporation site.
