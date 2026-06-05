-- Repair legacy Steam OAuth rows without resetting balances, inventory, transactions, or settings.
-- Run this after 2026-06-05_account_linking_credentials.sql if Steam login still redirects with login_failed.

-- Ensure every 17-digit Steam player has a matching Steam identity row.
INSERT INTO auth_identities (
  provider,
  provider_user_id,
  account_id,
  username,
  avatar,
  email,
  email_normalized,
  display_on_profile,
  linked_at,
  last_login_at
)
SELECT
  'steam',
  p.steam_id,
  p.steam_id,
  COALESCE(NULLIF(p.username, ''), 'Steam User'),
  p.avatar,
  p.email,
  p.email_normalized,
  true,
  COALESCE(p.created_at, now()),
  COALESCE(p.last_login_at, now())
FROM players p
WHERE p.steam_id ~ '^[0-9]{17}$'
ON CONFLICT (provider, provider_user_id) DO UPDATE
SET
  account_id = EXCLUDED.account_id,
  username = COALESCE(NULLIF(auth_identities.username, ''), EXCLUDED.username),
  avatar = COALESCE(auth_identities.avatar, EXCLUDED.avatar),
  email = COALESCE(auth_identities.email, EXCLUDED.email),
  email_normalized = COALESCE(auth_identities.email_normalized, EXCLUDED.email_normalized),
  last_login_at = now();

-- If a Steam identity points at a deleted/nonexistent account, point it back to its Steam player row.
UPDATE auth_identities ai
SET account_id = ai.provider_user_id
WHERE ai.provider = 'steam'
  AND ai.provider_user_id ~ '^[0-9]{17}$'
  AND NOT EXISTS (
    SELECT 1 FROM players p WHERE p.steam_id = ai.account_id
  )
  AND EXISTS (
    SELECT 1 FROM players p WHERE p.steam_id = ai.provider_user_id
  );

-- Backfill display names for old Steam rows that were created with only a Steam ID.
UPDATE players p
SET username = COALESCE(NULLIF(p.username, ''), NULLIF(ai.username, ''), 'Steam User')
FROM auth_identities ai
WHERE ai.provider = 'steam'
  AND ai.provider_user_id = p.steam_id
  AND p.steam_id ~ '^[0-9]{17}$'
  AND (p.username IS NULL OR p.username = '');

-- Remove expired/ancient broken web sessions; this only logs users out, it does not delete accounts.
DELETE FROM web_sessions
WHERE COALESCE(expires_at, created_at + INTERVAL '30 days') < now();
