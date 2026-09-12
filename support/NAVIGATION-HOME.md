# Navigation home

The welcome banner is the visual anchor. Arcade, third-party games and a compact
connections ribbon occupy the main column; a current-user profile, Collection and
Community shortcuts occupy the sidebar. Mobile keeps a single reading column.

- Branding remains static: Welcome to the Family and OMERTA above the zap. Coin
  confirmations use a screen-reader status and the existing ping animation.
- The profile uses the same avatar, coin balance and B1 count as the account UI.
  Login, logout and balance updates refresh it through `updateStatusBar`.
- Shortcut icons are copied from the actual header controls, not a separate set.
- All 14 current library games use existing header artwork. Arcade scenes retain
  equipped item previews; no video downloads or autoplay video were introduced.
- Three repeated bands provide each overflowing ribbon's continuous rightward
  motion. Duplicate bands are excluded from screen-reader and tab navigation.
- Hover, focus and touch interaction pause motion. Edge controls reveal on
  pointer proximity or keyboard focus; touch devices show them without hover.
  Each row also has an explicit pause control. Reduced-motion preferences stop
  automatic motion. Off-screen and hidden-document animations stop scheduling.
- Disabled connection icons remain visible and open connection settings. They
  do not enable OAuth. Adult connections remain behind the existing adult gate.
- Native hover titles are removed from Navigation and header controls while
  accessible control names are retained. Tooltips elsewhere are unchanged.
- The full Sites & Integrations directory now lives in Legal → About, immediately
  before Who is mobs2r? Its filters, categories and status refresh still operate
  on that one directory; Quick Find's integration actions open its new location.

## Verification

`npm run check` includes the profile, service visibility, branding, gated routing
and relocation regression checks in `support/site-polish.test.js`.

An optional headless desktop/mobile interaction check is available at
`support/navigation-browser-check.cjs`. Run it with Playwright available via
`PLAYWRIGHT_MODULE` (module name or absolute module path) and an installed browser.
`PLAYWRIGHT_CHANNEL` defaults to `msedge`. This is a development-only check; no
Playwright dependency or browser is added to the production application. It
blocks API requests and does not sign in or write to production.

This change requires no database migration, OAuth scope change or new service.
