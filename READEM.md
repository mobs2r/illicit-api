# Illicit Restricted Features

This document is the isolated technical guide for the optional NSFW / 18+ surfaces in Illicit. The normal `README.md` intentionally describes only the SFW application. These features stay hidden until a signed-in user completes the age check for the current browser session.

## Access boundary

- `POST /api/me/adult-session` validates the submitted birthdate and issues a signed proof.
- `DELETE /api/me/adult-session` ends the current browser's proof.
- Proofs expire after 12 hours, are bound to the current login token, remain browser-session scoped, and are checked again by every restricted API and profile surface.
- Chaster is a linked identity. It reuses the existing Illicit account and does not create a separate account system.
- Restricted connections are removed from unauthenticated configuration responses and public profiles unless the viewer and profile settings permit them.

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
- `locked_launch_configs` and `locked_launch_sessions` store the local tracking configuration and session history.
- `chasterstrike_steam_connections` stores one encrypted Steam match-history connection per account with no plaintext credential columns.
- `chasterstrike_share_codes` stores the encrypted, deduplicated queue and masked hints.
- `chasterstrike_lock_profiles` stores minimal wearer/keyholder snapshots.
- `chasterstrike_demo_logs` stores parsed player results, transparent consequence plans, and one-time action state.
- Restricted e621, Lovense, and PiShock profile fields live on the player record and have separate visibility flags.
