# ResupplyLocker web embed layers

These files are tiny public relays. Railway continues to serve the application and API; the host only serves one HTML file containing the iframe, responsive sizing, route forwarding, and canonical metadata. Never paste `server.js`, `.env`, OAuth secrets, `API_SECRET`, or `SESSION_SECRET` into one of these hosts.

## Required Railway setting

The Railway app deliberately refuses unknown iframe parents. After choosing the final hostnames, set this variable in the Railway service and redeploy:

```text
EMBED_ALLOWED_ORIGINS=https://example.neocities.org,https://example.tumblr.com,https://example.github.io,https://example.pages.dev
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

1. On the web, open **Settings**, choose the blog, turn on **Enable custom theme**, and select **Edit Theme → Edit HTML**.
2. Back up the old theme, replace the complete theme source with this file, choose **Update Preview**, then **Save**.
3. Ensure the blog is visible to people without a Tumblr account.
4. Add the exact `https://<blog>.tumblr.com` origin to `EMBED_ALLOWED_ORIGINS` and redeploy Railway. The repository already permits `https://www.tumblr.com` so Tumblr's theme-editor preview can frame the app; that editor origin does not replace the public blog origin.
5. Use normal Tumblr posts, tags, screenshots, and reblogs to lead people to the custom-theme URL. Replacing the theme does not turn the iframe itself into a Tumblr post.

A paid custom domain is unnecessary; the free `tumblr.com` subdomain is the useful discovery identity.

## GitHub Pages

File: `github-pages-embed.html`

1. Create a public repository or a dedicated public branch/folder for the relay.
2. Put this file at the publishing-source root and name it `index.html`. An empty `.nojekyll` file is optional for this plain static page.
3. Open **Repository Settings → Pages**, choose **Deploy from a branch**, select the branch and either `/ (root)` or `/docs`, then save.
4. Add `https://<owner>.github.io` to `EMBED_ALLOWED_ORIGINS` and redeploy Railway. Do not include the repository path in the origin.

GitHub Pages serves static files only; PHP is neither needed nor supported for this relay.

## Cloudflare Pages

File: `cloudflare-pages-embed.html`

Fastest one-off setup:

1. Rename the downloaded file to `index.html` and put it in an otherwise empty folder.
2. In **Workers & Pages**, choose **Create application → Get started → Drag and drop your files**, select the folder, and deploy.
3. Add the final `https://<project>.pages.dev` origin to `EMBED_ALLOWED_ORIGINS` and redeploy Railway.

For automatic updates, connect a small GitHub/GitLab repository instead, use no framework, leave the build command empty, and publish the directory containing `index.html`. Cloudflare does not let a Direct Upload project switch to Git integration later, so use Git integration from the start if automatic deployment matters.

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
