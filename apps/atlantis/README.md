# Atlantis Chat

> Historical prototype reference. The `atlantis` branch now runs the root Omerta interface and server with `PRODUCT_PROFILE=atlantis`. Do not deploy this directory's old server or upload its old index as the current release. See [the shared-interface runbook](../../support/ATLANTIS-SHARED.md). The descriptions below apply only to the retired standalone prototype.

Private, independent application in the same repository as Omerta. This build prepares a limited Neocities release: a curated collection, daily coins, and solo practice. **Publishing remains gated on dedicated credentials and live sign-in verification.** Nothing in this directory changes the root application's entry point or deploys a service.

## Implemented

- Standalone server, dependency lock, explicit asset allowlist and dedicated environment variables.
- Compact window-style frontend, deep-blue dark theme and yellow-accented light theme with trident branding. Relative asset paths support opening `public/index.html` directly: practice games and the real shared catalog work locally, while sign-in and currency actions remain unavailable without the server.
- Steam, Google, Discord and Twitch authentication paths. Incomplete providers are not offered. Real provider round trips still require Atlantis credentials and a running dedicated database.
- Independent accounts, balance, fixed-price collection and transaction ledger. The static catalog contains 80 reviewed standard Omerta arcade items and the five original Atlantis items. IDs and arcade prices are preserved; trident branding overrides two display names. Nothing is imported from Omerta at runtime.
- Search, type/ownership filters, price/name sorting, consistent SVG item icons, and one owned item per account. Equipment is ownership-checked and stored by slot. Balls, cue balls, cues, felts and trails affect the local pool table; the profile badge appears in Your Account.
- Fixed daily claim: 100 base coins, one claim per UTC day. Proposed streak rule: +1% for each consecutive day after the first, capped at +30%. Missing a day resets the streak, not the balance. The cap is an initial economic setting, not an approved permanent rule.
- Row-locked claims and purchases with uniqueness constraints; browser input cannot set prices or awards.
- Local typing and pool practice, original library notes and separate operating-cost disclosure. Practice games intentionally do not issue currency based on client-reported scores.
- Default-private deployment password, explicit public-release opt-in, exact iframe-origin allowlist, CSRF checks, dedicated session cookie, request limits, strict content policy and generic infrastructure errors.

## Independent deployment

Use the dedicated Railway service pointing to branch `atlantis`, root directory `/`, and Dockerfile path `Dockerfile.atlantis` in the service settings. This installs the app's pinned dependencies and copies only its runtime into the image. Start with `node server.js` in the container, health-check `/health`, enable IPv6 egress for Supabase, and use one replica. Local development can run `pnpm install --frozen-lockfile` here and `pnpm start`. Omerta continues from `main` with its existing service configuration.

Use a **new** Supabase project and dedicated server database credentials. Do not reuse the existing project's connection string, keys, sessions, account tables, or balances. The installation marker and legacy-table checks are a secondary safeguard, not a substitute for confirming the actual project before connecting. No database schema is created automatically at startup.

The operator's `continued-dev.sql` is deliberately outside Git. Apply it manually only to that new database, after verifying its project identity. It enables RLS with no browser policies and revokes browser-role access. The server needs a trusted database role with access to the Atlantis tables. No Supabase credential belongs in browser code. Configure database TLS with certificate verification; do not disable certificate verification to make a connection work.

Set the variables listed in `.env.example` in the new service. The server does not load this example or a `.env` file automatically. Use a fresh random session secret (at least 32 characters) and private password. Production requires an HTTPS origin. The origin must be the actual Atlantis host, not illicit.page. Keep the Basic-auth password enabled for private testing; any nonempty username works. For the approved public release, deliberately set `ATLANTIS_PUBLIC_RELEASE=true` and remove the private password. A missing password alone never makes the application public.

Register each provider's exact Atlantis callback, using `/auth/steam/callback`, `/auth/google/callback`, `/auth/discord/callback`, or `/auth/twitch/callback`. Prefer separate OAuth applications, not repurposed Omerta credentials. Twitch requires a confidential application for the server code exchange. Do not publish OAuth secrets or tokens. Tokens are not retained by this initial application.

## Required before release

1. Provision and validate the isolated database; test concurrent daily claims/purchases against PostgreSQL and verify RLS with browser roles.
2. Test successful, denied, replayed and expired authentication callbacks for all four actual provider apps. Add explicit authenticated account linking: currently different provider identities create different accounts, with no unsafe email/name auto-merge.
3. Port reviewed Steam B1 and Super Animal Royale bonus collectors. **These bonuses are not implemented yet.** They must use verified linked Steam identities, bounded upstream requests and server-side stored values, never client-reported counts.
4. Add verified skill-game reward protocols if practice games are to pay coins. Cosmetic equipment is implemented; it does not change game physics or award coins.
5. Add moderated community features, reporting, blocking, privacy controls and age-appropriate policies before opening social participation. A curated catalog alone does not establish a child-safe service. No user-generated public feed or chat is exposed in this build.
6. Replace or fully review the deprecated Discord Passport adapter before public release; conduct a broader authentication/dependency/security audit. The pinned `qs` override addresses the [reviewed denial-of-service advisory](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g). An audit pass is not a security guarantee.
7. Confirm a domain, restore/backup procedure, accessibility/browser QA, moderation ownership and independently allocated operating costs. Do not assign Omerta's existing bills to Atlantis or treat unprovisioned services as free.

## Content and source boundary

There are no imports from the Omerta server or frontend, no adult integrations, no wagering endpoints, no shared rewards, and no runtime documentation ingestion. Only the five explicit public files are served. The server and browser share one immutable catalog; prices are still enforced on the server. Do not broaden static serving to the repository root.

Keep this repository private. A future open-source release should be a reviewed export of Atlantis-only files with a deliberate license and dependency/asset review, **not** a public fork carrying Omerta's history. Private infrastructure credentials and continuation SQL must remain excluded.

## Tests

Run `pnpm test` in this directory. Unit tests cover calendar/streak rules, trusted catalog prices, transaction commit/rollback paths and the database marker. HTTP tests cover the private gate, route isolation, CSRF, unauthenticated mutations, safe errors and refusal to use legacy environment variables. Store tests use a mock client; they are not evidence of live PostgreSQL concurrency or successful external OAuth.

## Neocities Main-Page Release

The user selected replacement of `https://mobs2r.neocities.org/`, not a second path. Do not replace it with a placeholder or the existing Omerta wrapper.

1. Verify the dedicated Railway service uses this application's directory, not the repository root. The copied service initially referenced Omerta variables; those are not Atlantis credentials. This server ignores unprefixed credentials and refuses the legacy database marker.
2. Apply the operator's external `continued-dev.sql` to the Atlantis database only. The equipment migration and rolled-back ownership/privilege checks were applied to the isolated Atlantis project on 2026-09-10. Security advisor's RLS-with-no-policies notices are intentional for these server-only tables; do not add public policies to silence them. See [Supabase's explanation](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy).
3. Configure its dedicated database URL, fresh session secret, actual HTTPS origin, and provider callbacks. Confirm `/health` returns `product: atlantis` and no configuration error. Test real sign-in and a claim/purchase/equip round trip before publication.
4. Set `ATLANTIS_EMBED_ALLOWED_ORIGINS=https://mobs2r.neocities.org`. Keep first-party session cookies Secure, HttpOnly and SameSite=Lax. No credentialed CORS permission for Neocities is needed.
5. Generate the single-file page with `node support/render-neocities.js https://VERIFIED-ATLANTIS-HOST`. The command writes HTML to stdout; save the reviewed output as `index.html` outside Git. There is no runtime URL parameter for choosing a backend.
6. Sign in to Neocities, back up its current `index.html`, and upload only that generated file. Do not upload the repository, SQL, environment files or backend code.
7. Verify the guest iframe loads, its ready message arrives from the correct origin and window, mobile scrolling works, and Open Atlantis launches the dedicated app. Check the standalone sign-in flow separately. Keep the old index backup for rollback.

The iframe is deliberately guest-only: practice games, library and catalog work there. Sign-in, claims, purchases and equipment management open the first-party Atlantis tab. It does not attempt to bypass third-party cookie protections, share sessions through messages or promise that a top-level login signs in the frame. The persistent fallback link remains usable when embedding fails. No microphone, camera, payment, clipboard or top-navigation permissions are requested.

### Verification Scope

Unit/HTTP tests include offline and blocked-storage browsing, all item images, guest-only iframe behavior, equipment authorization, exact frame policies and explicit release opt-in. Live SQL checks verified the ownership foreign key, idempotent equipment selection and lack of browser-role access, inside a rolled-back transaction. These do not substitute for real provider round trips or concurrent production-connection tests. B1/SAR collectors, account linking, chat and multiplayer remain future work and are not advertised as working features in this release.
# September 11 navigation refresh

The window now follows Omerta's Navigation / Games / Shop / Inventory / Item Wiki / Account / Upkeep structure, with a separate Daily / Pool / Typing / Library game strip. Inventory filters the account's owned catalog; Shop exposes fixed-price collection; Item Wiki is read-only. These are views of the existing Atlantis APIs, not a connection to Omerta's economy.

The original welcome banner and blue/yellow themes remain. Adult integrations and wagering routes remain unavailable on the server. Full Omerta parity is not implemented: community chat, user-to-user trading, music, and other community modules still need separate server implementations and SFW review. Account currently focuses the existing sign-in/account panel; it is not a new profile editor.
