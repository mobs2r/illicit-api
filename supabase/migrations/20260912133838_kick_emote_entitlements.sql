-- Omerta only. Subscription evidence never comes from an authenticated browser.
CREATE TABLE IF NOT EXISTS public.kick_emote_entitlements (
  provider text NOT NULL DEFAULT 'kick' CHECK (provider = 'kick'),
  provider_user_id text NOT NULL,
  channel_slug text NOT NULL CHECK (channel_slug ~ '^[a-z0-9_-]{1,25}$'),
  broadcaster_user_id text NOT NULL CHECK (broadcaster_user_id ~ '^[1-9][0-9]{0,18}$'),
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('chat.message.sent', 'channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts')),
  tenure_months integer CHECK (tenure_months BETWEEN 0 AND 1200),
  PRIMARY KEY (provider_user_id, channel_slug),
  FOREIGN KEY (provider, provider_user_id) REFERENCES public.auth_identities(provider, provider_user_id) ON DELETE CASCADE
);
ALTER TABLE public.kick_emote_entitlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kick_emote_entitlements FROM PUBLIC, anon, authenticated;
-- The existing server uses its private Postgres connection, never browser Supabase access.
COMMENT ON TABLE public.kick_emote_entitlements IS 'Server-verified Kick subscriptions for linked Omerta identities; chat badge observations expire after 15 minutes.';
