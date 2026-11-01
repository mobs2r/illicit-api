# Changelog

Player- and operator-visible changes to Omerta Chat and the Illicit API. Newest first. Add a line under **Unreleased** with every change; date the section when it ships.

## Unreleased

- Profiles can take comments. Each player picks Off, Friends (the default) or Everyone in Settings or on their profile's Comments tab. The profile owner can delete any comment there and authors can delete their own; deleting removes the text at once. Banned, chat-banned and blocked players cannot comment, a block in either direction also hides the comments, a banned owner's profile takes no new comments, the chat link and word filters and rate limits apply, and Report sends a comment to the existing moderator report queue. Not in Atlantis. Profile reports are one per reporter and comment and no longer collide with chat reports. The `20261101140000_profile_comments.sql` migration is held until the owner approves it. Until it is applied the routes answer 503, and the tab and the setting stay hidden.

- Bots never send a message to DeepSeek (directly, through OpenRouter, or through a compatible URL on DeepSeek's host) for people in the EU, EEA, UK, Switzerland, Monaco, San Marino, Vatican City or Andorra, or for anyone whose region the server cannot confirm. A DM bot says why it cannot answer (the same text whether the region is confirmed or unknown), a room bot tells only the sender with a private notice at most once every ten minutes (the notice log drops expired and then oldest entries past 5,000), the desk test returns 451, and OpenRouter calls from those people skip DeepSeek-hosted routes. The region comes from a trusted geo header named in `AI_COUNTRY_HEADER` (unset by default), a European Railway edge always counts as Europe, and `AI_REGION_FROM_EDGE=1` lets a non-European edge count as outside.

- `npm run migrate` now runs each migration file's BEGIN, SQL and COMMIT (or ROLLBACK) on one connection. When given a pool it borrows a client and releases it afterwards, so a transaction can no longer be split across pooled connections.

- Chaster-Strike now offers the versioned LockLink Windows installer as an explicitly optional enhancement. Chaster-Strike still works without it; LockLink adds Omerta sign-in, live CS2 actions, a draggable timer HUD, automatic SteamID64 detection, and separate match attribution for main and alternate accounts without asking for a server URL or pairing secret.

- Chaster-Strike reads RUSH demos. The Railway build compiles a patched demo parser from a pinned demoparser commit, which fixes the MalformedMessage error on rush_001. The rustup installer is checked by sha256 and the compile is cached between deploys. RUSH is detected from the server's game mode, and RUSH is a selectable mode that is on by default for new contracts. The native addon is not committed.

- Chaster-Strike keyholders can set every rank_v2 amount (win, defeat, draw, kill, death, top/bottom fragger, negative K/D, loss streak, humiliation, team kill, kick, co-op, match limit) in seconds, minutes, hours or days. A severe loss now adds a timed frost (4h by default) instead of a freeze only the keyholder can lift; "Until Unfrozen" keeps the old freeze as an opt-in. The severe-loss death cliff is 10 in Wingman and 8 in RUSH. Wearers can still only tighten.

- Compressed request bodies reject trailing bytes, closing a denial-of-service path. body-parser is 1.20.9 (GHSA-27r3-jxmh-p828).

- Operators can run a read-only, redacted credential-decryption audit before rotating encryption-linked secrets; the audit never overwrites an unreadable saved credential.

- Outbound HTTP redirects strip credential headers across origins. follow-redirects is 1.16.1 (GHSA-q3jh-wrc6-jgq8, GHSA-8r9p-f939-6h3c).

- Illicit Corporation contact now has private, persistent guest/account support tickets, linked-account emotes and a verified owner/admin inbox, without mixing ticket conversations into public chat.

- The public economy dashboard responds again. Super Animal Royale level updates broadcast the refreshed level. CS2 demo uploads and the resolver share a 512 MiB default cap (`MAX_CS2_DEMO_BYTES`).
- Cod.City chat gets the same emote library as Omerta chat (Steam plus linked Twitch, Kick, Discord and Telegram), and the lookup no longer waits on a Steam backpack refresh, which was timing out Cod.City's request and dropping every emote.
- Chaster-Strike's X link opens Omerta Connections at the X provider and recognizes the exact Steam identity verified in both services; opted-in public reports use the full Steam-style identity/rank/stats card without capability links or credentials, full cards restore a readable rank label, and Steam card status now explains whether privacy hid identity details.

- Chaster-Strike settings and toolbar controls stay fully reachable inside Chaster: long menus scroll by wheel or keyboard instead of being clipped, and action buttons wrap on narrower embeds.

- Cod.City exposes an account-wide PiLLS Popped count from confirmed swallows; buying, collecting and retrying a pill never inflate it.

- Closing a Cod.City cosmetic picker no longer shows a focus error when its previous control disappears.

- Cod.City's loadout preview holds the selected weapon with its equipped finish, retains the selection while inspecting cosmetics, and defaults to the hooded CIA operative without granting inventory items.

- Cod.City's 3D backpack preview is allowed by both the page and server embed policies, fixing the blocked frame inside Omerta.

- Cod.City backpack uses the game's Bunny-backed preview catalog for original camo artwork and an interactive 3D loadout preview; no cosmetic ownership or game-access rules change.

- Beleaf, Nekoadz, Zorpians and Raticals artwork now follows their live contract metadata instead of stale indexer token URIs, with bounded IPFS reads and unchanged ownership and visibility checks.

- Cod.City requests the registered Xbox Collections token audience exactly as listed in Microsoft's service-specific routing table; HTTPS transport and entitlement requirements are unchanged.
- Cod.City Xbox checks report safe authentication-stage, HTTP and TLS diagnostics without logging account identities or credential material; non-JSON Microsoft errors retain their correct status.
- Cod.City Xbox checks use a sourced Microsoft catalog of CoD editions and DLC, with searchable per-SKU results, bounded batches, and unconfirmed visibility distinguished from missing ownership. Existing game-access requirements are unchanged.
- Omerta Chat accessibility: every tab now passes an axe WCAG 2.2 AA audit (named filters and sort menus, readable red and grey text, artist-coloured art titles lifted to 4.5:1, larger art card text, a heading on every view); also a main landmark, a valid tab bar, a keyboard-scrollable chat log, labels on economy controls, a heading per tab, and readable red status text.
- Chaster-Strike's footer uses the shared Illicit footer style (mark and type) with only Platform, Omerta Chat and Chaster links.
- Optional Tor mirrors: `services/tor-onion` publishes a `.onion` address per site, and `ONION_URL` advertises it with `Onion-Location`.
- MIT license, `MAINTAINING.md` handbook, and `npm test` on every push through GitHub Actions.

## 2026-10-12

- Plain-HTTP visits to omerta.chat and the Railway hosts redirect to HTTPS; `/.well-known/security.txt` published.

## 2026-10-11

- gKnuckle odds voting: players spend coins to push vending and perk odds up or down over a rolling 7-day window.
- The new coin image shows in pool status text and flying-coin effects.

## 2026-10-10

- gKnuckle WiSHES ledger and the roach MiLL: bank value splits into xenium (20), platinum (5) and gold (1) roaches and mills into coins.
- New Omerta coin image everywhere coins are shown.
- Illicit Corporation branding in Omerta Chat's info section.
- Riff Rush asks whether an Xbox 360 controller is a guitar, for XInput guitars on Windows Chromium.

## 2026-10-09

- Crypto balls are donation-only; donations get an amount slider, QR codes and wallet prompts.
- Riff Rush: career setlist with star gates, practice loops, modifiers, song previews and a timing breakdown.
- Cod.City: shop equips, bulk drop reveals, locker search, match XP display, once-only match pay, weapon finish swatches.
- gKnuckle bugz persisted with overflow conversion.

## 2026-10-08

- Riff Rush joins the arcade, with Clone Hero libraries, an SD card disc and a public-domain setlist.
- Wii Remote, DolphinBar and multi-cursor controls across Omerta.
- Cod.City hub and inventory: launch, stats, level-up drops, daily shop, loadout and skins.

## Earlier

See `git log` for the history before this changelog started.
