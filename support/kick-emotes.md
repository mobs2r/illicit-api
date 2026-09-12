# Kick emotes — Omerta only

Linked Kick accounts receive public global emotes from Kick's website catalog.
Channel subscriber emotes require server-verified evidence. Merely linking Kick,
following a channel, using an emote, or sending a badge object from a browser
does not grant them. Kick's public API does not list all a viewer's subscriptions.

## Enable channel verification

1. Apply `supabase/migrations/20260912133838_kick_emote_entitlements.sql` to
   **Omerta's database only**. Global emotes still work if this migration is missing.
2. Deploy this version of Omerta, then enable webhooks in the existing Kick
   developer application's settings. Set its webhook URL to
   `https://illicit.up.railway.app/webhooks/kick` (or the canonical Omerta server
   origin with `/webhooks/kick`). This is **not** the OAuth redirect URL.
3. Subscribe that application to the desired broadcasters using Kick's official
   `POST https://api.kick.com/public/v1/events/subscriptions`, an app access token
   obtained through the client-credentials grant, and the broadcaster's **user ID**:

   ```json
   {
     "broadcaster_user_id": 123,
     "method": "webhook",
     "events": [
       { "name": "chat.message.sent", "version": 1 },
       { "name": "channel.subscription.new", "version": 1 },
       { "name": "channel.subscription.renewal", "version": 1 },
       { "name": "channel.subscription.gifts", "version": 1 }
     ]
   }
   ```

   Only subscribe channels intentionally selected for this integration. An app
   access token avoids changing ordinary users' minimal `user:read` login scope.
   Tokens and client secrets stay on the server. There is no whole-platform chat
   listener and no automatic subscription import. Without registered channels,
   only globals are available; the app does not pretend otherwise.
4. A user links Kick, speaks in a watched channel where they subscribe, then
   refreshes Omerta's emote picker. New/renewed/gifted subscription events also
   unlock that channel for already-linked recipients.

## Trust and expiry

- Verify the RSA-SHA256 signature over message ID, delivery timestamp, and exact
  request bytes using Kick's published public key; reject unsigned/old deliveries.
- Read only the actual sender's subscriber badge, not a replied-to sender or
  message text. A badge is a 15-minute observation, **not** a permanent grant.
  `count` is stored as tenure only. New/renewed/gifted events use `expires_at`.
- Persist only evidence for linked Kick IDs, not message bodies, unrelated users,
  or their social graphs. Unlinking deletes evidence via the identity foreign key.
- Recheck expiry on every emote entitlement load (including sends/reactions).
  Cached images/catalogs never grant access. Slugs are bound to the broadcaster's
  user ID and website channel ID separately; these IDs are not interchangeable.
- Older/duplicate events cannot extend access; expiry comes from the signed
  event, never from the retry time. Subscription cancellation does not itself
  imply immediate loss of paid access. Existing observed badges must be renewed
  by new evidence; future explicit subscription expiry remains authoritative.
- The table is server-only, with RLS and no browser-role grants. No Atlantis
  entrypoint, branch, database, or deployment is changed.

The website catalog endpoints are undocumented and can change or reject requests.
Failures hide unavailable emotes with a retry delay; no cookie scraping, bot-block
bypass, or unverified fallback is used. Kick's signing key is pinned in
`support/kick-emotes.js`; compare it with the official public-key endpoint when
investigating signature failures.

References: [official events](https://docs.kick.com/events/event-types),
[webhook signatures](https://docs.kick.com/events/webhook-security),
[subscription API](https://api.kick.com/swagger/doc.yaml),
[public key](https://api.kick.com/public/v1/public-key).
