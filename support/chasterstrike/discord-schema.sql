CREATE TABLE IF NOT EXISTS public.chasterstrike_discord_bot (
  bot text PRIMARY KEY CHECK (bot = 'ChasterStrike'),
  application_id text NOT NULL CHECK (application_id ~ '^[0-9]{17,20}$'),
  bot_user_id text CHECK (bot_user_id IS NULL OR bot_user_id ~ '^[0-9]{17,20}$'),
  username text CHECK (username IS NULL OR char_length(username) BETWEEN 1 AND 32),
  connected boolean NOT NULL DEFAULT false,
  intents integer NOT NULL CHECK (intents >= 0 AND intents <= 1048575),
  last_heartbeat_at timestamptz,
  last_ready_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_discord_bot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_discord_bot FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_discord_inbound (
  event_id text PRIMARY KEY CHECK (event_id ~ '^[0-9]{17,20}$'),
  channel text NOT NULL CHECK (channel IN ('dm', 'guild', 'slash')),
  discord_user_id text NOT NULL CHECK (discord_user_id ~ '^[0-9]{17,20}$'),
  command text NOT NULL CHECK (char_length(command) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_discord_inbound ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_discord_inbound FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_discord_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discord_user_id text NOT NULL CHECK (discord_user_id ~ '^[0-9]{17,20}$'),
  steam_id text,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 800),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_discord_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_discord_feedback FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_discord_feedback_recent ON public.chasterstrike_discord_feedback (created_at);

CREATE TABLE IF NOT EXISTS public.chasterstrike_discord_links (
  discord_user_id text PRIMARY KEY CHECK (discord_user_id ~ '^[0-9]{17,20}$'),
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  chaster_user_id text NOT NULL CHECK (char_length(chaster_user_id) BETWEEN 1 AND 80),
  username text CHECK (username IS NULL OR char_length(username) BETWEEN 1 AND 32),
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS chasterstrike_discord_links_steam ON public.chasterstrike_discord_links (steam_id);
ALTER TABLE public.chasterstrike_discord_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_discord_links FROM PUBLIC, anon, authenticated;
