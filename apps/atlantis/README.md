# Atlantis Chat

Private, independent application in the same repository as Omerta. This is an initial implementation, **not a public-release-ready replacement**. Nothing in this directory changes the root application's entry point or deploys a service.

## Implemented

- Standalone server, dependency lock, explicit asset allowlist and dedicated environment variables.
- Compact window-style frontend, deep-blue dark theme and yellow-accented light theme with trident branding. Relative asset paths support opening `public/index.html` directly: practice games and the real shared catalog work locally, while sign-in and currency actions remain unavailable without the server.
- Steam, Google, Discord and Twitch authentication paths. Incomplete providers are not offered. Real provider round trips still require Atlantis credentials and a running dedicated database.
- Independent accounts, balance, fixed-price collection and transaction ledger.
- Fixed daily claim: 100 base coins, one claim per UTC day. Proposed streak rule: +1% for each consecutive day after the first, capped at +30%. Missing a day resets the streak, not the balance. The cap is an initial economic setting, not an approved permanent rule.
- Row-locked claims and purchases with uniqueness constraints; browser input cannot set prices or awards.
- Local typing and pool practice, original library notes and separate operating-cost disclosure. Practice games intentionally do not issue currency based on client-reported scores.
- Private deployment password, CSRF checks, dedicated session cookie, request limits, strict content policy and generic infrastructure errors.

## Independent deployment

Use a **new** Railway service pointing to this repository with root directory `apps/atlantis`. Install with `pnpm install --frozen-lockfile`, start with `node server.js`, health-check `/health`. Use Node 22 or later. Leave the existing Omerta service and root start command unchanged. Start with one replica: request throttles are in-memory; sessions and economy state are in PostgreSQL.

Use a **new** Supabase project and dedicated server database credentials. Do not reuse the existing project's connection string, keys, sessions, account tables, or balances. The installation marker and legacy-table checks are a secondary safeguard, not a substitute for confirming the actual project before connecting. No database schema is created automatically at startup.

The operator's `continued-dev.sql` is deliberately outside Git. Apply it manually only to that new database, after verifying its project identity. It enables RLS with no browser policies and revokes browser-role access. The server needs a trusted database role with access to the Atlantis tables. No Supabase credential belongs in browser code. Configure database TLS with certificate verification; do not disable certificate verification to make a connection work.

Set the variables listed in `.env.example` in the new service. The server does not load this example or a `.env` file automatically. Use a fresh random session secret (at least 32 characters) and private password. Production requires an HTTPS origin. The origin must be the actual Atlantis host, not illicit.page. Keep the Basic-auth password enabled for testing; any nonempty username works.

Register each provider's exact Atlantis callback, using `/auth/steam/callback`, `/auth/google/callback`, `/auth/discord/callback`, or `/auth/twitch/callback`. Prefer separate OAuth applications, not repurposed Omerta credentials. Twitch requires a confidential application for the server code exchange. Do not publish OAuth secrets or tokens. Tokens are not retained by this initial application.

## Required before release

1. Provision and validate the isolated database; test concurrent daily claims/purchases against PostgreSQL and verify RLS with browser roles.
2. Test successful, denied, replayed and expired authentication callbacks for all four actual provider apps. Add explicit authenticated account linking: currently different provider identities create different accounts, with no unsafe email/name auto-merge.
3. Port reviewed Steam B1 and Super Animal Royale bonus collectors. **These bonuses are not implemented yet.** They must use verified linked Steam identities, bounded upstream requests and server-side stored values, never client-reported counts.
4. Add ownership-checked cosmetic equipment and verified skill-game reward protocols. The current collection records ownership; items do not yet change gameplay appearance.
5. Add moderated community features, reporting, blocking, privacy controls and age-appropriate policies before opening social participation. A curated catalog alone does not establish a child-safe service. No user-generated public feed or chat is exposed in this build.
6. Replace or fully review the deprecated Discord Passport adapter before public release; conduct a broader authentication/dependency/security audit. The pinned `qs` override addresses the [reviewed denial-of-service advisory](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g). An audit pass is not a security guarantee.
7. Confirm a domain, restore/backup procedure, accessibility/browser QA, moderation ownership and independently allocated operating costs. Do not assign Omerta's existing bills to Atlantis or treat unprovisioned services as free.

## Content and source boundary

There are no imports from the Omerta server or frontend, no adult integrations, no wagering endpoints, no shared rewards, and no runtime documentation ingestion. Only the four explicit public files are served. The server and browser share one immutable catalog; prices are still enforced on the server. Do not broaden static serving to the repository root.

Keep this repository private. A future open-source release should be a reviewed export of Atlantis-only files with a deliberate license and dependency/asset review, **not** a public fork carrying Omerta's history. Private infrastructure credentials and continuation SQL must remain excluded.

## Tests

Run `pnpm test` in this directory. Unit tests cover calendar/streak rules, trusted catalog prices, transaction commit/rollback paths and the database marker. HTTP tests cover the private gate, route isolation, CSRF, unauthenticated mutations, safe errors and refusal to use legacy environment variables. Store tests use a mock client; they are not evidence of live PostgreSQL concurrency or successful external OAuth.
