# ResupplyLocker web embed layers

These files are tiny public relays. Railway continues to serve the application and API; the host only serves one HTML file containing the iframe, responsive sizing, route forwarding, and canonical metadata. Never paste `server.js`, `.env`, OAuth secrets, `API_SECRET`, or `SESSION_SECRET` into one of these hosts.

## Current live instances

| Address | Role | Host |
| --- | --- | --- |
| <https://illicit.page/> | Primary public address | mmm.page custom domain |
| <https://mobs2r.mmm.page/> | mmm.page project address | mmm.page |
| <https://mobs2r.neocities.org/> | Static discovery relay | Neocities |
| <https://illicit.up.railway.app/> | Canonical application and API | Railway |
| <https://omerta.chat/> | First-party Neocities relay custom domain | Neocities |

Railway is the application. The other addresses are public shells that display that same Railway deployment, so an application update does not need to be copied into every host.

Every standalone relay also uses the same OMERTA PNG hosted at `asset.mmm.page` for its browser favicon and Apple touch icon. This keeps the identity consistent on GitHub Pages, Neocities, Cloudflare Pages, Hot Page, and every generated static-host package instead of falling back to a host's generic document icon.

Every relay also mirrors the live application's scrolling browser title. Static hosts cannot execute the PHP entry point themselves, so the Railway application generates the same title frames and sends them to the trusted parent relay. The relay verifies that the message came from `https://illicit.up.railway.app` before updating its own browser tab. The mmm.page Code Embed additionally installs the shared favicon into the parent page when the editor permits it.

## Required Railway setting

The Railway app deliberately refuses unknown iframe parents. After choosing the final hostnames, set this variable in the Railway service and redeploy:

```text
EMBED_ALLOWED_ORIGINS=https://mobs2r.neocities.org,https://mobs2r.github.io,https://example.pages.dev,https://example.hot.page
```

Use origins only: `https://` plus the hostname, with no path, query, or trailing slash. A GitHub project site such as `https://example.github.io/omerta/` uses the origin `https://example.github.io`. Keep `ALLOWED_ORIGINS` for frontends that are intentionally trusted to make credentialed cross-origin API requests; these public relays normally belong only in `EMBED_ALLOWED_ORIGINS`.

Railway variables are plain text. Do not paste Markdown brackets, quotes, or the repository path. Set the variable on the same Railway service and environment that serves `illicit.up.railway.app`, then redeploy or restart that deployment. `/health` now reports the normalized values under `configuration.embed_allowed_origins`; the application's `Content-Security-Policy` response header must list the same host in `frame-ancestors`.

`omerta.chat` is currently a first-party Neocities custom-domain relay. It is
already accepted by the application CORS and frame policy, so its iframe can
load the Railway application without adding a wildcard. If you later move the
DNS record directly to Railway, add `omerta.chat` as a Railway custom domain
and keep `PUBLIC_API_URL` on the canonical HTTPS origin (or set it to
`https://omerta.chat` once DNS is healthy); OAuth callback URLs are derived
from that value. Do not add `omerta.chat` to the Atlantis service or to
`ATLANTIS_EMBED_ALLOWED_ORIGINS`.

Once Railway is healthy, test each wrapper with `?art`, `?arcade=typing`, and `?id=1`. The wrapper keeps its own pathname while mirroring the app query and hash, so GitHub project sites do not jump out of their repository folder.

## mmm.page

File: `mmm-page-embed.html`

1. Open the mmm.page project and add or edit its Code Embed.
2. Replace the complete Code Embed contents with this fragment. It is intentionally not a full HTML document.
3. Publish the project. The existing `illicit.page` and `*.mmm.page` frame policy already covers this layer.

## Neocities

**Current direction (September 18, 2026):** Neocities remains the Omerta relay. Tumblr uses `support/tumblr-embed.html`, which points at the dedicated Atlantis Chat service so Tumblr only receives the family-friendly product profile. Back up the existing hosted document before replacing it. The Atlantis service must be deployed from its own Railway environment and database; never point a Tumblr wrapper at the Omerta origin.

File: `neocities-embed.html`

1. Create or open the Neocities site dashboard.
2. Download the layer, rename it to `index.html`, and replace the starter `index.html` with it. The built-in editor can also accept the complete file contents.
3. Add the exact `https://<site>.neocities.org` origin to `EMBED_ALLOWED_ORIGINS`, redeploy Railway, and open the site.
4. Complete the Neocities site description and tags, then publish small native update pages when there is a meaningful OMERTA release. The site profile and updates are the discovery surface; the iframe is the application surface.

The free Neocities plan is enough for this one-file relay. A custom domain is a paid Supporter feature and is not required.

## Tumblr (Atlantis Chat)

File: `tumblr-embed.html`

This layer intentionally targets `https://ill.up.railway.app` (Atlantis), not `https://illicit.up.railway.app` (Omerta). Keep the Atlantis policy allow-list and response sanitizer enabled; do not add adult, Chaster, gambling, or restricted provider routes to the Atlantis service.
The standalone relay's canonical URL is the Tumblr blog (`https://mobs2r.tumblr.com/`); only the iframe `src` and trusted `postMessage` origin point at Railway.

> **Insecure / not recommended:** the relay rendered successfully at first, but the project's Tumblr account was automatically terminated immediately after testing. The termination screen did not identify a specific rule. This label describes platform/account-enforcement risk, not a confirmed credential leak in the relay. Do not test this layer on an account you cannot afford to lose; a normal Tumblr page with an ordinary link to `https://illicit.page/` is the safer Tumblr presence.

The HTML remains downloadable for inspection and for an approved/restored account, but it is no longer advertised as Ready. If Tumblr explicitly approves the use:

1. On the web, open **Settings**, choose the blog, turn on **Enable custom theme**, and select **Edit Theme → Edit HTML**.
2. Back up the old theme, replace the complete theme source with this file, choose **Update Preview**, then **Save**.
3. Add the exact `https://<blog>.tumblr.com` origin to the Atlantis service's `ATLANTIS_EMBED_ALLOWED_ORIGINS` and redeploy that service.
4. Confirm the blog remains public and verify the relay without assuming that a successful preview means the account is safe from later enforcement.

## GitHub Pages

File: `github-pages-embed.html`

Recommended first setup for this project:

1. On GitHub, create a new **public** repository, for example `omerta`.
2. From the Illicit **Integration Downloads** tab, download **ResupplyLocker · GitHub Pages**. Rename the downloaded file to `index.html`.
3. In the new repository choose **Add file → Upload files**, upload `index.html`, and commit it to `main`. An empty `.nojekyll` file is optional for this plain static page.
4. Open **Repository Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, then select **Save**.
5. Wait for the Pages deployment to finish. The current project repository publishes at `https://mobs2r.github.io/omerta/`.
6. In Railway, append `https://mobs2r.github.io` to the existing comma-separated `EMBED_ALLOWED_ORIGINS` value and redeploy. Use only the origin: do not include `/omerta/` or a trailing slash.
7. Verify these routes:
   - `https://mobs2r.github.io/omerta/?art`
   - `https://mobs2r.github.io/omerta/?arcade=typing`
   - `https://mobs2r.github.io/omerta/?id=1`

For a different GitHub account, the equivalent Railway origin is `https://<owner>.github.io`.

GitHub Pages serves static files only; PHP is neither needed nor supported for this relay.

### If GitHub Pages says Railway refused to connect

The checked-in GitHub wrapper already points to `https://illicit.up.railway.app/?embed=github-pages`. A refusal at the iframe boundary means Railway's deployed CSP did not authorize the parent page.

1. Set `EMBED_ALLOWED_ORIGINS=https://mobs2r.neocities.org,https://mobs2r.github.io` as raw text. Do not use `ALLOWED_ORIGINS`, brackets, quotes, `/omerta/`, a query, or a trailing slash.
2. Confirm the variable belongs to the Railway service and environment serving `illicit.up.railway.app`, then redeploy it.
3. Open `https://illicit.up.railway.app/health` and confirm `configuration.embed_allowed_origins` includes `https://mobs2r.github.io`.
4. In browser developer tools, inspect the Railway document response. `Content-Security-Policy` must include `https://mobs2r.github.io` inside `frame-ancestors`.

Changing the GitHub repository name or Pages path does not require another allowlist entry because all project sites under that account share the `https://mobs2r.github.io` origin.

Official reference: <https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site>

## Cloudflare Pages

File: `cloudflare-pages-embed.html`

Fastest one-off setup:

1. Rename the downloaded file to `index.html` and put it in an otherwise empty folder.
2. In **Workers & Pages**, choose **Create application → Get started → Drag and drop your files**, select the folder, and deploy.
3. Add the final `https://<project>.pages.dev` origin to `EMBED_ALLOWED_ORIGINS` and redeploy Railway.

For automatic updates, connect a small GitHub/GitLab repository instead, use no framework, leave the build command empty, and publish the directory containing `index.html`. Cloudflare does not let a Direct Upload project switch to Git integration later, so use Git integration from the start if automatic deployment matters.

Official references: <https://developers.cloudflare.com/pages/get-started/direct-upload/> and <https://developers.cloudflare.com/pages/framework-guides/deploy-anything/>

## Hot Page

File: `hot-page-embed.html`

Hot Page publishes normal HTML, CSS, and JavaScript sites at `https://<site>.hot.page`. Its current Free plan permits multiple sites, three pages per site, one style sheet, 100 MB storage, 1 GB bandwidth, and a custom domain, so the one-page relay does not require a paid plan.

1. Create a site in the editor at <https://hotpage.dev/> and make its `/` page the relay page.
2. Download **ResupplyLocker · Hot Page** from the Illicit **Integration Downloads** tab. Use the complete document as the root page source. If the editor exposes document sections separately, copy the matching `<head>`, `<style>`, `<body>`, and `<script>` contents into those sections without removing the iframe or route-sync script.
3. Publish the site and note its final address, such as `https://example.hot.page/`.
4. Append only `https://example.hot.page` to Railway `EMBED_ALLOWED_ORIGINS`, then redeploy. Do not add `https://hot.page`, `https://hotpage.dev`, a wildcard, or the trailing slash.
5. Check `/health`, then verify `?art`, `?arcade=typing`, and `?id=1` on the Hot Page address.

Hot Page's documentation describes it as a static-site editor using standard web technologies, but its editor can change independently. If it strips the iframe or inline script, publish a normal link to `https://illicit.page/` instead of weakening Railway's frame policy.

Official references: <https://docs.hot.page/> and <https://hot.page/pricing>

## Additional dedicated relay packages

The Downloads tab now generates a host-specific HTML file for every host below. Each download has its own `?embed=<host>` identity while sharing the reviewed static relay template, so routing and security fixes do not drift between copied files. Rename the download to `index.html`, publish it, then append only its stable production origin to Railway. Never allow an entire shared host with a wildcard.

| Package | Production origin shape | Setup and caveat |
| --- | --- | --- |
| Netlify | `https://<site>.netlify.app` | Put the file in an otherwise empty directory and use Netlify Drop, or connect a repository. Use the stable site hostname rather than a deploy-preview hostname. |
| GitLab Pages | GitLab's final `https://…gitlab.io` origin | Save it as `public/index.html` and use the current plain-HTML Pages setup. The project path is not part of the CSP origin. |
| Codeberg Pages | `https://<user>.codeberg.page` | Put `index.html` on the public repository's `pages` branch and configure the current Forgejo Pages webhook. |
| Render Static | `https://<site>.onrender.com` | Connect a one-file repository as a Static Site, use no build command, and publish the directory containing `index.html`. |
| Firebase Hosting | `https://<project>.web.app` | Run `firebase init hosting`, replace `public/index.html`, then run `firebase deploy --only hosting`. The no-cost Spark quota is suitable for a tiny shell. |
| Surge | `https://<site>.surge.sh` | Save as `index.html` in an empty directory and run the Surge CLI there. Choose one stable subdomain before adding the origin to Railway. |
| Vercel | stable production `https://<project>.vercel.app` | Technically compatible, but marked Restricted because the free Hobby plan is for personal, non-commercial use. |
| Azure Static Web Apps | final Azure production origin | Repository-backed and marked Restricted: Microsoft describes Free as intended for personal projects and provides no SLA. |
| Tilde Webspace | the tilde server's origin, not `/~username` | Upload as `~/public_html/index.html`. Tilde communities are independently operated; ask whether full-page external iframes are allowed. |
| Nekoweb | `https://<site>.nekoweb.org` | Experimental small-web option. Confirm the current content, iframe, automation, and bandwidth rules before publishing. |

Official setup references:

- Netlify Drop: <https://docs.netlify.com/start/quickstarts/netlify-drop-quickstart/>
- GitLab Pages: <https://pages.gitlab.io/>
- Codeberg Pages: <https://docs.codeberg.org/codeberg-pages/>
- Render Static Sites: <https://render.com/docs/static-sites>
- Firebase Hosting: <https://firebase.google.com/docs/hosting/quickstart>
- Surge: <https://surge.sh/help/>
- Vercel Hobby restrictions: <https://vercel.com/docs/plans/hobby>
- Azure Static Web Apps plans: <https://learn.microsoft.com/en-us/azure/static-web-apps/plans>
- Tilde Town `public_html`: <https://tilde.town/~login/wiki/editing-your-homepage/public_html.html>

## IndieWeb positioning

Static hosting is a normal IndieWeb deployment option, but the portable identity should remain the domain you control: `https://illicit.page/`. Treat these relays as discovery entrances and failure-tolerant transport, not ten separate canonical identities. Webmention, Micropub, feeds, and durable profile URLs should live on the canonical site rather than being faked inside each iframe wrapper. The IndieWeb static-hosting overview is at <https://indieweb.org/static_web_hosting>.

## Any other static host

File: `static-host-embed.html`

Publish it as `index.html` on any HTTPS host that permits inline JavaScript and an iframe to `https://illicit.up.railway.app`. Add the final exact origin to `EMBED_ALLOWED_ORIGINS`. If the host rewrites, sanitizes, or rejects the script or iframe, it is not compatible with this relay.

## Authentication and privacy behavior

- Sign-in starts in an origin-checked popup so an OAuth provider does not replace the host page inside the iframe.
- Some browsers partition storage by top-level site. A user may therefore need to sign in once per wrapper even though every wrapper reaches the same Illicit account.
- If a browser blocks the popup or embedded storage completely, use `https://illicit.page/` directly. Do not weaken the CSP or add a host-wide wildcard to work around a single browser.
- Each document declares `https://illicit.page/` as canonical so search engines can discover the relay without treating five copies as competing versions of the app.

## Update checklist

1. Replace only the host's HTML layer; the 1 MB+ application remains on Railway.
2. Confirm the Railway `/health` endpoint is healthy.
3. Confirm the iframe loads without a `frame-ancestors` console error.
4. Open `?art`, `?arcade=typing`, and `?id=1` on the wrapper.
5. Test one sign-in popup, sign-out, audio, fullscreen, and clipboard action.
6. Run `npm run check` before publishing repository changes.
