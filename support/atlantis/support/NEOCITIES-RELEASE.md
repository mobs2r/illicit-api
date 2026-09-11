# Neocities Release: Use the Wrapper, Not the App Document

The Neocities root must contain the rendered `neocities.template.html` wrapper as `index.html`. Do not upload `public/index.html` alone: it requires sibling CSS and JavaScript files and is intended to be served by the Atlantis server. A raw document with missing `style.css` renders as unstyled text and buttons.

## Release Checks

1. Deploy `apps/atlantis` using its documented server configuration and independent database. Keep secrets on Railway.
2. Verify the dedicated origin's `/api/config` returns JSON with `product: "atlantis"`, not an Omerta HTML fallback.
3. Verify `/style.css` returns CSS and `/app.js`, `/catalog.js`, and `/item-art.js` return JavaScript with successful status codes.
4. Configure `ATLANTIS_EMBED_ALLOWED_ORIGINS` to include `https://mobs2r.neocities.org`. Verify the response's frame-ancestors policy allows that origin.
5. Run `node apps/atlantis/support/render-neocities.js https://YOUR-VERIFIED-ATLANTIS-HOST` and save the generated document as Neocities's root `index.html`. The hostname is a placeholder; substitute the verified dedicated service.
6. Open Neocities and verify its document contains the Atlantis iframe, the iframe loads all assets, and the header reports the ready handshake. Test direct account access in a separate tab.

Do not substitute an Omerta service just because it returns HTTP 200. Do not copy production secrets or deploy adult functionality behind cosmetic hiding.

On September 10, 2026, the public Neocities document was the app HTML rather than the wrapper, `/style.css` returned 404, and `ill.up.railway.app/api/config` returned Omerta HTML. Recheck these live conditions before publishing; this observation is not a permanent service configuration.
