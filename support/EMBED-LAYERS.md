# ResupplyLocker web embed layers

These files are tiny public relays. Railway continues to serve the application and API; the host only serves one HTML file containing the iframe, responsive sizing, route forwarding, and canonical metadata. Never paste `server.js`, `.env`, OAuth secrets, `API_SECRET`, or `SESSION_SECRET` into one of these hosts.

## Current live instances

| Address | Role | Host |
| --- | --- | --- |
| <https://illicit.page/> | Primary public address | mmm.page custom domain |
| <https://mobs2r.mmm.page/> | mmm.page project address | mmm.page |
| <https://mobs2r.neocities.org/> | Static discovery relay | Neocities |
| <https://illicit.up.railway.app/> | Canonical application and API | Railway |

Railway is the application. The other addresses are public shells that display that same Railway deployment, so an application update does not need to be copied into every host.

## Required Railway setting

The Railway app deliberately refuses unknown iframe parents. After choosing the final hostnames, set this variable in the Railway service and redeploy:

```text
EMBED_ALLOWED_ORIGINS=https://mobs2r.neocities.org,https://example.github.io,https://example.pages.dev
```

Use origins only: `https://` plus the hostname, with no path, query, or trailing slash. A GitHub project site such as `https://example.github.io/omerta/` uses the origin `https://example.github.io`. Keep `ALLOWED_ORIGINS` for frontends that are intentionally trusted to make credentialed cross-origin API requests; these public relays normally belong only in `EMBED_ALLOWED_ORIGINS`.

Once Railway is healthy, test each wrapper with `?art`, `?arcade=typing`, and `?id=1`. The wrapper keeps its own pathname while mirroring the app query and hash, so GitHub project sites do not jump out of their repository folder.

## mmm.page

File: `mmm-page-embed.html`

1. Open the mmm.page project and add or edit its Code Embed.
2. Replace the complete Code Embed contents with this fragment. It is intentionally not a full HTML document.
3. Publish the project. The existing `illicit.page` and `*.mmm.page` frame policy already covers this layer.

## Neocities

File: `neocities-embed.html`

1. Create or open the Neocities site dashboard.
2. Download the layer, rename it to `index.html`, and replace the starter `index.html` with it. The built-in editor can also accept the complete file contents.
3. Add the exact `https://<site>.neocities.org` origin to `EMBED_ALLOWED_ORIGINS`, redeploy Railway, and open the site.
4. Complete the Neocities site description and tags, then publish small native update pages when there is a meaningful OMERTA release. The site profile and updates are the discovery surface; the iframe is the application surface.

The free Neocities plan is enough for this one-file relay. A custom domain is a paid Supporter feature and is not required.

## Tumblr

File: `tumblr-embed.html`

> **Insecure / not recommended:** the relay rendered successfully at first, but the project's Tumblr account was automatically terminated immediately after testing. The termination screen did not identify a specific rule. This label describes platform/account-enforcement risk, not a confirmed credential leak in the relay. Do not test this layer on an account you cannot afford to lose; a normal Tumblr page with an ordinary link to `https://illicit.page/` is the safer Tumblr presence.

The HTML remains downloadable for inspection and for an approved/restored account, but it is no longer advertised as Ready. If Tumblr explicitly approves the use:

1. On the web, open **Settings**, choose the blog, turn on **Enable custom theme**, and select **Edit Theme → Edit HTML**.
2. Back up the old theme, replace the complete theme source with this file, choose **Update Preview**, then **Save**.
3. Add the exact `https://<blog>.tumblr.com` origin to `EMBED_ALLOWED_ORIGINS` and redeploy Railway.
4. Confirm the blog remains public and verify the relay without assuming that a successful preview means the account is safe from later enforcement.

## GitHub Pages

File: `github-pages-embed.html`

Recommended first setup for this project:

1. On GitHub, create a new **public** repository, for example `omerta-mirror`.
2. From the Illicit **Integration Downloads** tab, download **ResupplyLocker · GitHub Pages**. Rename the downloaded file to `index.html`.
3. In the new repository choose **Add file → Upload files**, upload `index.html`, and commit it to `main`. An empty `.nojekyll` file is optional for this plain static page.
4. Open **Repository Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, then select **Save**.
5. Wait for the Pages deployment to finish. A project repository named `omerta-mirror` under the `mobs2r` account should publish at `https://mobs2r.github.io/omerta-mirror/`.
6. In Railway, append `https://mobs2r.github.io` to the existing comma-separated `EMBED_ALLOWED_ORIGINS` value and redeploy. Use only the origin: do not include `/omerta-mirror/` or a trailing slash.
7. Verify these routes:
   - `https://mobs2r.github.io/omerta-mirror/?art`
   - `https://mobs2r.github.io/omerta-mirror/?arcade=typing`
   - `https://mobs2r.github.io/omerta-mirror/?id=1`

For a different GitHub account, the equivalent Railway origin is `https://<owner>.github.io`.

GitHub Pages serves static files only; PHP is neither needed nor supported for this relay.

Official reference: <https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site>

## Cloudflare Pages

File: `cloudflare-pages-embed.html`

Fastest one-off setup:

1. Rename the downloaded file to `index.html` and put it in an otherwise empty folder.
2. In **Workers & Pages**, choose **Create application → Get started → Drag and drop your files**, select the folder, and deploy.
3. Add the final `https://<project>.pages.dev` origin to `EMBED_ALLOWED_ORIGINS` and redeploy Railway.

For automatic updates, connect a small GitHub/GitLab repository instead, use no framework, leave the build command empty, and publish the directory containing `index.html`. Cloudflare does not let a Direct Upload project switch to Git integration later, so use Git integration from the start if automatic deployment matters.

Official references: <https://developers.cloudflare.com/pages/get-started/direct-upload/> and <https://developers.cloudflare.com/pages/framework-guides/deploy-anything/>

## More compatible mirror candidates

These all accept plain HTML and can use `static-host-embed.html`. Give each mirror a stable production hostname, then append that exact origin to Railway's `EMBED_ALLOWED_ORIGINS`. Do not add preview-deployment hostnames or a wildcard for an entire multi-tenant hosting service.

| Host | Fit for this relay | Setup and caveat |
| --- | --- | --- |
| Cloudflare Pages | Best next mirror | A dedicated package already exists. Direct Upload can accept a folder containing `index.html`; the Free plan is ample for a one-file shell. A Direct Upload project cannot later be converted to Git integration. |
| Netlify | Easiest generic upload | Put `static-host-embed.html` in a folder as `index.html`, use Netlify Drop, publish the project, then allow the stable `https://<site>.netlify.app` origin. The $0 plan has hard monthly limits and pauses rather than billing past them. |
| GitLab Pages | Good source-controlled mirror | Publish the generic layer as plain HTML from a GitLab project. GitLab Pages uses CI/CD, supports plain HTML on its Free tier, and supplies a stable `gitlab.io` production address. |
| Codeberg Pages | Good open-source-community mirror | Put the generic layer in a public repository's `pages` branch and configure the Pages webhook. Use the final `https://<user>.codeberg.page` origin. Codeberg's Pages system recently changed, so follow its current webhook instructions exactly. |
| Vercel | Technically compatible, lower priority | Import a tiny repository containing `index.html` and use its stable production domain. Vercel's free Hobby plan is explicitly personal and non-commercial, so do not use it for the incorporated/commercial version without a suitable paid plan. |

Official references:

- Netlify Drop and the $0 hard-limit plan: <https://docs.netlify.com/start/quickstarts/netlify-drop-quickstart/> and <https://www.netlify.com/pricing/>
- GitLab Pages: <https://docs.gitlab.com/user/project/pages/>
- Codeberg Pages: <https://docs.codeberg.org/codeberg-pages/>
- Vercel Hobby restrictions: <https://vercel.com/docs/plans/hobby>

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
