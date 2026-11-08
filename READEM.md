# Illicit Restricted Features

## Strike Tape and Money Fence

Chaster-Strike remains inside the existing adult-gated app. Sync and dashboard are read paths. Analyze creates a saved judgement; an active extension session applies it automatically by default, while the manual-verification option keeps it pending for explicit Apply. Every remote mutation remains separately claimed and one-shot. Contracts, mode warnings, and daily relief reservations are documented in `support/chasterstrike/README.md`. Run the additive contract/bond schema block in `support/start-up.sql` before deploying these routes.

IllicitCoins are a closed grind economy. Bond coupons are treasury-funded, not newly minted yield; early-break haircuts fund that same reserve. Bonds never change lock time. Stripe, PayPal, and Coinbase connections remain link-only identity features, not checkout. No money or crypto buys coins, luck, lock time/relief, WEBFISHING cap increases, or boosters. Didit remains the free age-assurance door.

TODO: There is no existing supporter analyze-quota entitlement to extend in this pass. Leave paid quota unimplemented rather than introducing a billing provider. Any future USD/chain fulfillment must enforce a server-side allowlist limited to supporter cosmetics or analyze quota; it must never credit player balances, invoke `/api/private/add`, or trigger `add_time`, `remove_time`, or `freeze`. Donation/shop fulfillment is unchanged by this pass.

This document is the isolated technical guide for the optional NSFW / 18+ surfaces in Illicit. The normal `README.md` intentionally describes only the SFW application. These features stay hidden until a signed-in user completes third-party age assurance and starts an adult session in the current browser.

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

### Fanvue

Fanvue is a link-only identity connection. It uses the same authenticated one-time link ticket and fresh 18+ session as other restricted account links. It does not create a primary login. The requested scope is `read:self` only: no refresh, chat, media, or payment scopes. PKCE S256 and HTTP Basic client authentication are required. A rotating refresh token is not stored. Leave `FANVUE_CLIENT_ID` and `FANVUE_CLIENT_SECRET` unset to keep the button disabled. Register this exact callback in the Fanvue Developer Area when credentials are added:

`https://illicit.up.railway.app/auth/fanvue/callback`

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

The files under `support/garrys_lock` connect a Garry's Mod server to a Locked Launch session. The addon receives a per-session bridge token, shows the timer plus active rule summaries, and reports events only for SteamIDs that opted in. Configured rules can add lock time. On a keyholder-held lock, removing time stays pending until that Chaster keyholder or an admin approves it. A verified server auto-applies time removal only on a self-lock. A self-lock is a live lock whose keyholder is null; the wearer may approve, and a verified server owned by someone else may apply that relief. Game servers authenticate events with a per-server secret that is shown once and stored only as a hash. The wearer's Omerta account cannot approve or edit rules while a different Chaster keyholder holds the lock. Ending local tracking does not unlock the Chaster lock. The addon never receives Chaster credentials.

New tables live in the Postgres schema `chasterstrike` and are applied from `supabase/migrations/20261018052000_garrys_lock_rules.sql`. An active session scores its rules snapshot. Session start stores the live Chaster keyholder id. A restart on the same lock, or a new lock with that same keyholder, carries the previous snapshot forward. Account rules seed only the first snapshot for that keyholder. Account-rules saves check the configured lock even when no session is active, refuse a cleared config while a keyholder id is stored, and fail closed if that lock cannot be verified. On a keyholder lock only that keyholder can loosen the snapshot. An admin who is not wearing it can only tighten it, and that includes the penalty's filters, cooldown, cap, and approval as well as its minutes. A restart that now reads as a self-lock keeps the previous keyholder id, and while that id is stored every edit stays a keyholder-lock edit. Renaming a relief counts as a new relief. A session rules write matches the stored snapshot and returns 409 when it changed. The API does not create them at boot. Until that migration is applied, the bridge keeps the timer and reports nobody, and event ingest returns 503. Row level security is enabled. The migration creates `omerta_app` as `NOLOGIN NOBYPASSRLS` when that role is missing and forces row level security. `public.locked_launch_events` remains the older audit log and still depends on the database owner until its own `omerta_app` policies exist.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/locked-launch/status` | Return saved game configs, linked services, and recent sessions |
| GET | `/api/chaster/locks` | List and normalize locks visible to the linked account |
| DELETE | `/api/chaster/disconnect` | Revoke stored access and end local tracking without changing remote locks |
| POST | `/api/locked-launch/config` | Save Chaster and game-specific settings |
| POST | `/api/locked-launch/session` | Start read-only tracking and issue a bridge token |
| GET | `/api/locked-launch/session/:id` | Refresh lock state, extensions, and synchronization health |
| POST | `/api/locked-launch/session/:id/end` | End local tracking without changing the remote lock |
| GET | `/api/locked-launch/bridge/:id` | Serve the authenticated Garry's Mod timer, opted-in SteamIDs, and rule summaries |
| POST | `/api/locked-launch/bridge/:id/events` | Garry's Mod events use the server secret and rules engine. Every other game keeps the bridge-token audit row |
| GET / PUT | `/api/locked-launch/session/:id/rules` | Read or replace the session snapshot. A stale snapshot returns 409 |
| GET | `/api/locked-launch/garrys-lock/status` | Show the wearer's session and, for its keyholder, the session id and snapshot |
| PUT | `/api/locked-launch/garrys-lock/rules` | Save account rules. The configured lock is checked even between sessions |
| GET / POST | `/api/locked-launch/session/:id/participants` | List players, or add a SteamID as pending until that account confirms |
| POST | `/api/locked-launch/session/:id/participants/confirm` | The signed-in Steam account confirms its own pending invite |
| DELETE | `/api/locked-launch/session/:id/participants/:steamId` | Remove an opted-in SteamID |
| GET | `/api/locked-launch/session/:id/consequences` | List recent rule consequences without player identifiers |
| POST | `/api/locked-launch/session/:id/consequences/:consequenceId/approve` | Keyholder approves a pending time change |
| POST | `/api/locked-launch/session/:id/consequences/:consequenceId/reject` | Keyholder rejects a pending time change |
| POST | `/api/locked-launch/servers` | Register a game server and show its secret once |
| POST | `/api/locked-launch/servers/:serverKey/verify` | Admin marks a registered game server verified or unverified |

## Chaster-Strike

The `/chaster-strike` route opens the full Illicit shell and uses the existing login. A verified user links Steam and Chaster, then connects Steam match history using the revocable Game Authentication Code and Most Recently Completed Match Token from [CS2 Personal Game Data](https://steamcommunity.com/my/gcpd/730/?tab=authcodes).

Credentials and sharing codes are AES-GCM encrypted at rest; only masked hints return to the browser. The API follows Valve's `GetNextMatchSharingCode` chain into a private queue and stores only minimal wearer/keyholder snapshots. An authenticated user can analyze a queued token, paste a sharing code, or upload a decompressed `.dem`, select one player and consequence preset, inspect the parsed result, and explicitly approve a remote action.

The native parser runs in an isolated child process. Uploads stream to temporary disk, analysis results are stored in `chasterstrike_demo_logs`, and each result can claim its remote action only once. Valve's match-history API enumerates sharing codes but does not return demo bytes, so sharing-code analysis needs `CS2_DEMO_RESOLVER_URL`; direct `.dem` uploads do not.

The Chaster partner extension uses these production endpoints:

- Main page: `https://illicit.up.railway.app/chaster-strike/extension`
- Configuration page: `https://illicit.up.railway.app/chaster-strike/extension/config`
- Webhook: `https://illicit.up.railway.app/webhooks/chasterstrike`

The iframe tokens are exchanged by the backend and are removed from the browser URL immediately after parsing. The main page receives only Chaster's wearer-safe lock projection, while session configuration is stored through Chaster's configuration API. Automatic application is enabled by default; a wearer or keyholder can enable manual verification in the configuration page. Full lock records, the developer token, webhook credentials, and iframe tokens are never persisted in browser storage.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/chasterstrike/dashboard` | Return linked identities, masked queue state, scopes, and minimal lock-profile snapshots |
| POST | `/api/chasterstrike/steam-connection` | Encrypt and verify Steam match-history credentials and queue newer tokens |
| POST | `/api/chasterstrike/sync` | Continue the next-sharing-code chain with cooldown and backoff handling |
| DELETE | `/api/chasterstrike/steam-connection` | Delete credentials and queued codes while retaining analyses |
| POST | `/api/chasterstrike/analyze` | Parse an upload, resolve a sharing code, or consume an encrypted queued code |
| GET | `/api/chasterstrike/history` | Return the user's latest analysis and action states |
| POST | `/api/chasterstrike/:analysisId/apply` | Explicitly claim and apply one pending result to a selected active lock |
| POST | `/api/chasterstrike/extension/session` | Exchange a Chaster main token for a privacy-safe extension view |
| POST / PUT | `/api/chasterstrike/extension/configuration` | Load or save Chaster's partner-session configuration |
| POST | `/webhooks/chasterstrike` | Receive Basic-authenticated, idempotent Chaster extension events |

### Consequence safety

Synchronization never mutates a lock. Analysis creates a saved judgement and, for an active extension session using the default automatic policy, immediately passes that judgement through the same one-shot Apply safeguards. Manual-verification and non-extension flows require the explicit Apply Consequence action. Adding time is generally available to a wearer; relief and freeze changes require the corresponding extension action to be enabled or the connected account to hold the necessary grant. Failed, partial, or uncertain remote actions are terminal and are not automatically retried, which prevents duplicate lock changes.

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
| `FANVUE_CLIENT_ID` | For Fanvue linking | Confidential OAuth client ID. Unset keeps Fanvue disabled |
| `FANVUE_CLIENT_SECRET` | For Fanvue linking | Confidential client secret. Token exchange uses HTTP Basic, not the POST body |
| `FANVUE_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/fanvue/callback` |
| `CHASTER_OAUTH_SCOPE` | No | Defaults to `profile locks keyholder` |
| `CHASTER_API_URL` | No | Defaults to `https://api.chaster.app` |
| `CHASTER_EXTENSION_API_TOKEN` | For the partner extension | Server-only developer token for the Chaster Extensions API |
| `CHASTER_EXTENSION_CLIENT_ID` | Optional | Extension application client ID; defaults to `CHASTER_CLIENT_ID` |
| `CHASTER_STRIKE_EXTENSION_SLUG` | No | Partner extension slug; defaults to `chaster-strike` |
| `CHASTER_STRIKE_WEBHOOK_USERNAME` | For extension webhooks | Dedicated Basic Auth username supplied to Chaster |
| `CHASTER_STRIKE_WEBHOOK_PASSWORD` | For extension webhooks | Dedicated Basic Auth password supplied to Chaster |
| `MAX_CS2_DEMO_BYTES` | No | Upload/download limit; defaults to 512 MiB. Set the same value on the CS2 demo resolver (`MAX_DECOMPRESSED_DEMO_BYTES`) |
| `CS2_DEMO_RESOLVER_URL` | For sharing codes | HTTPS service receiving `POST { "shareCode": "CSGO-..." }` and returning `{ "demoUrl": "https://...match.dem" }` |
| `CS2_DEMO_RESOLVER_TOKEN` | Optional | Bearer token sent only to the configured resolver |

Never commit real OAuth secrets, Steam authentication codes, sharing codes, tokens, or device credentials.

## LockLink desktop handoff

LockLink is an optional Windows companion. Chaster-Strike continues to work without it through the normal extension, saved match history, share codes, and demo analysis. Installing LockLink adds live CS2 actions, a draggable timer HUD, automatic active-SteamID64 detection, and separate match attribution for main and alternate accounts. The extension links to the versioned installer release; it does not silently install or require the desktop app.

- `GET /api/locklink/oauth/start` validates a temporary `127.0.0.1` callback and opens Omerta sign-in.
- `GET /api/locklink/oauth/continue` binds the signed-in adult account to its active Chaster-Strike extension session and issues a hashed, one-use grant.
- `POST /api/locklink/oauth/claim` consumes that two-minute grant and returns a revocable device credential.
- `POST /api/locklink/telemetry` accepts bounded Valve GSI match summaries, retains each detected SteamID64, and uses the active extension contract for idempotent settlement.

## Database records

- `auth_identities` stores the linked Chaster identity; sensitive tokens are encrypted.
- `age_verifications` stores minimal provider decisions and HMAC vendor references; it has no raw identity or biometric columns.
- `locked_launch_configs` and `locked_launch_sessions` store the local tracking configuration and session history.
- `chasterstrike_steam_connections` stores one encrypted Steam match-history connection per account with no plaintext credential columns.
- `chasterstrike_share_codes` stores the encrypted, deduplicated queue and masked hints.
- `chasterstrike_lock_profiles` stores minimal wearer/keyholder snapshots.
- `chasterstrike_demo_logs` stores parsed player results, transparent consequence plans, and one-time action state.
- `chasterstrike_extension_sessions` stores the active extension-session identifier, bounded configuration, and minimal lock/account mapping needed for actions.
- `chasterstrike_extension_webhook_events` stores Chaster request IDs for idempotency without retaining complete webhook payloads.
- Restricted e621, Lovense, and PiShock profile fields live on the player record and have separate visibility flags.
