# Illicit Corporation

This branch is the neutral entry point for the Illicit ecosystem. Its front page introduces the company, maps six non-adult platform services, and links to the two independent chat worlds. The public [Illicit Corporation static-site repository](https://github.com/mobs2r/illicit-corporation-site) publishes only these front-end assets at `https://mobs2r.github.io/illicit-corporation-site/`; the mmm.page widget remains a separate publishing step.

## Branches and deployments

| Branch | Purpose | Deployment |
| --- | --- | --- |
| `main` | Illicit Corporation information site and the future shared-platform template | Public static mirror on GitHub Pages; not yet embedded into mmm.page |
| `omerta` | Omerta Chat application and its current API runtime | Omerta Chat Railway service; source-branch switch must be deployed before `main` changes are merged |
| `atlantis` | Separate PG Atlantis Chat application | Atlantis Chat Railway service |

Feature branches should target the product they change. The open WalletConnect / crypto-donation / Resupply commerce work targets `omerta` until shared modules have been extracted and verified in both products. Do not merge a product branch wholesale into `main` or use `main` as an accidental release lane for either chat.

The history on `main` still contains the previous Omerta implementation, including the large `server.js`, assets, and tests. This first branch split changes the public front page and release direction **without pretending the API has already been extracted**. The next architectural step is to move truly shared contracts into modules and separate product-specific routes, migrations, and policy checks. Preserve the existing live deployments until those boundaries are proven.

## Local preview

The corporate front page is a standalone HTML document: open `index.html` directly to inspect the layout. A full local API run uses `npm install` and `npm start`; it requires the environment described in `.env.example`. Never put production API secrets, Supabase project refs, or third-party game files into git. Leave `LIBRARY_MINECRAFT_IMAGE_URL`, `LIBRARY_WEBFISHING_IMAGE_URL`, `WEBFISHING_BRIDGE_DLL_URL`, `WEBFISHING_CATALOG_URL`, `OMERTA_SUPABASE_PROJECT_REF`, and `ATLANTIS_SUPABASE_PROJECT_REF` empty unless you are pointing a private deployment at files you host yourself. The same asset keys can be set in `support/external-assets.json`; environment variables win. Empty values keep the process up: library images return 404 with a short explanation, the WEBFISHING zip is built without its DLL and says so in `INSTALL.md`, and the item catalog stays empty while startup logs that `WEBFISHING_CATALOG_URL` is unset. A configured DLL URL is fetched asynchronously, shared across concurrent downloads, and cached for 15 minutes. That fetch times out with HTTP 504 and any other failure returns HTTP 502.

Useful links:

- [Omerta Chat](https://omerta.chat/)
- [Atlantis Chat](https://ill.up.railway.app/)
- [Integration packages endpoint](https://illicit.up.railway.app/api/integrations/downloads)

Omerta and Atlantis remain separate worlds; following their links never transfers an identity, wallet, or balance.

## GitHub Pages and mmm.page

The private application repository's current GitHub plan does not support Pages. A separate public repository publishes only `index.html` and `manifest.webmanifest`, with no server code, migrations, or secrets. The Pages URL is `https://mobs2r.github.io/illicit-corporation-site/`. Keep the public repository synchronized when this source page changes.

When ready, paste [`support/mmm-corporation-embed.html`](support/mmm-corporation-embed.html) into an mmm.page HTML/embed block and verify the rendered height on desktop and mobile. The static corporate page contains no login or payment flow. Keep the Omerta and Atlantis embeds in their own branches; their OAuth and session origins are not interchangeable with the corporation site.

---

# Illicit Restricted Features

## Strike Tape and Money Fence

Chaster-Strike remains inside the existing adult-gated app. Analyze, sync, and dashboard are read/analysis paths, never Chaster mutation paths. The pending inbox only previews saved judgements; Apply Consequence remains explicit and one-shot. Contracts, mode warnings, and daily relief reservations are documented in `support/chasterstrike/README.md`. Run the additive contract/bond schema block in `support/start-up.sql` before deploying these routes.

IllicitCoins are a closed grind economy. Bond coupons are treasury-funded, not newly minted yield; early-break haircuts fund that same reserve. Bonds never change lock time. Stripe, PayPal, and Coinbase connections remain link-only identity features, not checkout. No money or crypto buys coins, luck, lock time/relief, WEBFISHING cap increases, or boosters. Didit remains the free age-assurance door.

TODO: There is no existing supporter analyze-quota entitlement to extend in this pass. Leave paid quota unimplemented rather than introducing a billing provider. Any future USD/chain fulfillment must enforce a server-side allowlist limited to supporter cosmetics or analyze quota; it must never credit player balances, invoke `/api/private/add`, or trigger `add_time`, `remove_time`, or `freeze`. Donation/shop fulfillment is unchanged by this pass.

The sections below are the technical guide for the optional NSFW / 18+ surfaces in Illicit. These features stay hidden until a signed-in user completes third-party age assurance and starts an adult session in the current browser.

## Access boundary

- `GET /api/adult-verification/providers` returns only production providers whose complete server-side configuration is present.
- `POST /api/adult-verification/didit/start` creates a hosted, account-bound Didit session for the dedicated age-over-18 workflow.
- `POST /api/adult-verification/didit/webhook` accepts only fresh HMAC-signed vendor results. The return route also performs a server-to-server decision lookup, so a browser query string can never approve itself. Even after Didit marks the session Approved, the server transiently requires an approved ID result with an 18+ document birthdate, approved liveness, and approved face match before storing a pass decision.
- `GET /api/adult-verification/status` reports the signed-in account's current minimal assurance state.
- `POST /api/me/adult-session` checks the durable approved vendor decision and issues a signed browser proof. It does not accept a birthday as proof in production.
- `DELETE /api/me/adult-session` ends the current browser's proof.
- Proofs expire after 12 hours, are bound to the current login token, remain browser-session scoped, and are checked again by every restricted API and profile surface.
- Vendor decisions expire after `AGE_VERIFICATION_VALID_DAYS` (365 by default), after which the user chooses a provider again.
- Chaster is a linked identity. It reuses the existing Illicit account and does not create a separate account system.
- Restricted connections are removed from unauthenticated configuration responses and public profiles unless the viewer and profile settings permit them.

## Age-assurance vendor choice and cost

The browser renders the provider catalog returned by the server rather than hard-coding a single button. This means users can choose among every fully configured adapter. The first production adapter is Didit because its published Free plan includes 500 Full KYC sessions per workspace each month with no monthly charge or card requirement. The free bundle is ID Verification + Passive Liveness + Face Match + Device/IP Analysis; configure a dedicated workflow to approve only when the verified document birthdate is age 18 or older. Didit's separately metered face-only Age Estimation module is not assumed to be free. Didit also publishes ISO/IEC 27001, SOC 2, and iBeta Level 1 PAD claims for its infrastructure and liveness component. Review the current [Didit pricing details](https://didit.me/pricing/) and [Didit integration documentation](https://docs.didit.me/integration/api-full-flow) before launch because vendor terms can change.

The other suggested vendors were not enabled as fake or generic buttons:

- Yoti provides a free sandbox, while its free Digital ID age checks are offered only when used alongside another Yoti age-verification product. See [Yoti's sandbox](https://developers.yoti.com/identity-verification/sandbox) and [Digital ID age-check terms](https://www.yoti.com/blog/free-digital-id-age-checks/).
- Persona's normal free access is a time-limited sandbox trial; its published Essential production plan starts with a monthly contract. See [Persona plan details](https://help.withpersona.com/articles/6oZbzp7jb7AWGClF5vpY3K/).
- Veriff publishes a 15-day trial and a paid monthly minimum for production. See [Veriff self-serve pricing](https://www.veriff.com/plans/self-serve).
- Sumsub publishes a 14-day trial with 50 checks, followed by a paid commitment. See [Sumsub pricing](https://sumsub.com/pricing2/).
- FaceTec's demos and internal proof-of-concept use are free, but production liveness use is billed with a minimum commitment or through a partner. See [FaceTec pricing](https://www.facetec.com/pricing).
- k-ID, OneID, and ID.me advertise verified age or identity products but do not publish an unconditional ongoing free production-verification tier suitable for this deployment. They should be added only after obtaining exact commercial terms and implementing their signed callback protocol.

Do not call self-declared birthday entry "certified." `AGE_VERIFICATION_ALLOW_SELF_ATTESTATION=true` exists only as an explicit local-development escape hatch and must remain false on Railway.

### Privacy boundary

Illicit stores the provider name, status, threshold, assurance method, verification/expiry times, workflow version, and an HMAC of the vendor session reference. It deliberately discards vendor payload identity fields. Raw ID documents, selfies, facial templates, exact birthdates, names, addresses, and extracted document data must never be copied into `age_verifications`, logs, analytics, profile settings, or support tickets.

## Connected services

### Chaster

Chaster OAuth provides the account and lock access used by Locked Launch and Chaster-Strike. Tokens are encrypted at rest. Register this exact production callback in the Chaster dashboard:

`https://illicit.up.railway.app/auth/chaster/callback`

The authorization routes are `GET /auth/chaster` and `GET /auth/chaster/callback`.

### e621, Lovense, and PiShock

- e621 verifies a username once with the supplied API key. The API key is not stored.
- Lovense and PiShock are profile-link fields, not device-control implementations.
- Locked Launch can record PiShock-related audit preferences, but the current integration does not send PiShock or Lovense device commands.
- Each connection has an independent public-profile visibility setting through `PATCH /api/me/adult-connection-display`.

Connection routes:

| Method | Path | Purpose |
|---|---|---|
| POST / DELETE | `/api/me/e621-link` | Verify or remove an e621 profile link |
| POST / DELETE | `/api/me/lovense-link` | Save or remove a Lovense profile link |
| POST / DELETE | `/api/me/pishock-link` | Save or remove a PiShock profile link |
| PATCH | `/api/me/adult-connection-display` | Change restricted profile-link visibility |

## Locked Launch / Garry's Lock

The files under `support/garrys_lock` connect a Garry's Mod server to a temporary tracking session. The addon receives a per-session bridge token, displays synchronized read-only lock state, and forwards server/player events for auditing. Ending local tracking never changes or unlocks the remote Chaster lock.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/locked-launch/status` | Return saved game configs, linked services, and recent sessions |
| GET | `/api/chaster/locks` | List and normalize locks visible to the linked account |
| DELETE | `/api/chaster/disconnect` | Revoke stored access and end local tracking without changing remote locks |
| POST | `/api/locked-launch/config` | Save Chaster and game-specific settings |
| POST | `/api/locked-launch/session` | Start read-only tracking and issue a bridge token |
| GET | `/api/locked-launch/session/:id` | Refresh lock state, extensions, and synchronization health |
| POST | `/api/locked-launch/session/:id/end` | End local tracking without changing the remote lock |
| GET | `/api/locked-launch/bridge/:id` | Serve the authenticated Garry's Mod timer state |
| POST | `/api/locked-launch/bridge/:id/events` | Record authenticated addon events |

## Chaster-Strike

The `/chaster-strike` route opens the full Illicit shell and uses the existing login. A verified user links Steam and Chaster, then connects Steam match history using the revocable Game Authentication Code and Most Recently Completed Match Token from [CS2 Personal Game Data](https://steamcommunity.com/my/gcpd/730/?tab=authcodes).

Credentials and sharing codes are AES-GCM encrypted at rest; only masked hints return to the browser. The API follows Valve's `GetNextMatchSharingCode` chain into a private queue and stores only minimal wearer/keyholder snapshots. An authenticated user can analyze a queued token, paste a sharing code, or upload a decompressed `.dem`, select one player and consequence preset, inspect the parsed result, and explicitly approve a remote action.

The native parser runs in an isolated child process. Uploads stream to temporary disk, analysis results are stored in `chasterstrike_demo_logs`, and each result can claim its remote action only once. Valve's match-history API enumerates sharing codes but does not return demo bytes, so sharing-code analysis needs `CS2_DEMO_RESOLVER_URL`; direct `.dem` uploads do not.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/chasterstrike/dashboard` | Return linked identities, masked queue state, scopes, and minimal lock-profile snapshots |
| POST | `/api/chasterstrike/steam-connection` | Encrypt and verify Steam match-history credentials and queue newer tokens |
| POST | `/api/chasterstrike/sync` | Continue the next-sharing-code chain with cooldown and backoff handling |
| DELETE | `/api/chasterstrike/steam-connection` | Delete credentials and queued codes while retaining analyses |
| POST | `/api/chasterstrike/analyze` | Parse an upload, resolve a sharing code, or consume an encrypted queued code |
| GET | `/api/chasterstrike/history` | Return the user's latest analysis and action states |
| POST | `/api/chasterstrike/:analysisId/apply` | Explicitly claim and apply one pending result to a selected active lock |

### Consequence safety

Synchronization and analysis never mutate a lock. A remote mutation requires the separate, explicit Apply Consequence action. Adding time is generally available to a wearer; relief and freeze changes require the connected account to control that wearer as keyholder. Failed, partial, or uncertain remote actions are terminal and are not automatically retried, which prevents duplicate lock changes.

Use a private test lock and harmless values for end-to-end validation. A healthy deployment and passing static checks do not prove that the authenticated analyze/apply flow has been exercised safely.

## Railway variables

| Variable | Required | Purpose |
|---|---|---|
| `DIDIT_AGE_API_KEY` | For certified 18+ access | Server-only key used to create and retrieve hosted Didit sessions |
| `DIDIT_AGE_WORKFLOW_ID` | For certified 18+ access | Dedicated Full KYC workflow whose pass condition requires a verified document age of 18 or older |
| `DIDIT_AGE_WEBHOOK_SECRET` | For certified 18+ access | HMAC secret for `/api/adult-verification/didit/webhook` |
| `AGE_VERIFICATION_VALID_DAYS` | No | Durable vendor decision lifetime; defaults to 365 days |
| `AGE_VERIFICATION_ALLOW_SELF_ATTESTATION` | Development only | Birthday fallback; keep `false` in production because it is not vendor assurance |
| `CHASTER_CLIENT_ID` / `CHASTER_OAUTH_CLIENT_ID` | For Chaster | OAuth client ID |
| `CHASTER_CLIENT_SECRET` / `CHASTER_OAUTH_CLIENT_SECRET` | For Chaster | OAuth client secret |
| `CHASTER_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/chaster/callback` |
| `CHASTER_OAUTH_SCOPE` | No | Defaults to `profile locks keyholder` |
| `CHASTER_API_URL` | No | Defaults to `https://api.chaster.app` |
| `MAX_CS2_DEMO_BYTES` | No | Upload/download limit; defaults to 160 MiB |
| `CS2_DEMO_RESOLVER_URL` | For sharing codes | HTTPS service receiving `POST { "shareCode": "CSGO-..." }` and returning `{ "demoUrl": "https://...match.dem" }` |
| `CS2_DEMO_RESOLVER_TOKEN` | Optional | Bearer token sent only to the configured resolver |

Never commit real OAuth secrets, Steam authentication codes, sharing codes, tokens, or device credentials.

## Database records

- `auth_identities` stores the linked Chaster identity; sensitive tokens are encrypted.
- `age_verifications` stores minimal provider decisions and HMAC vendor references; it has no raw identity or biometric columns.
- `locked_launch_configs` and `locked_launch_sessions` store the local tracking configuration and session history.
- `chasterstrike_steam_connections` stores one encrypted Steam match-history connection per account with no plaintext credential columns.
- `chasterstrike_share_codes` stores the encrypted, deduplicated queue and masked hints.
- `chasterstrike_lock_profiles` stores minimal wearer/keyholder snapshots.
- `chasterstrike_demo_logs` stores parsed player results, transparent consequence plans, and one-time action state.
- Restricted e621, Lovense, and PiShock profile fields live on the player record and have separate visibility flags.
