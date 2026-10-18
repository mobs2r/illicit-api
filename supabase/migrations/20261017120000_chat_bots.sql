-- Omerta Chat bots. Accounts are players with is_bot, created only by an administrator.
-- Tokens are stored as SHA-256 hashes. Prompts record that a person messaged the bot first.
-- The database owner (the API) is the only role that can read or write these tables.

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.chat_bots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL UNIQUE REFERENCES public.players(steam_id) ON DELETE CASCADE,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$'),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40 AND display_name !~ '[[:cntrl:]]'),
  owner_account_id text NOT NULL REFERENCES public.players(steam_id),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (account_id = 'chatbot:' || slug)
);
ALTER TABLE public.chat_bots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_bots FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chat_bot_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id uuid NOT NULL REFERENCES public.chat_bots(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  token_prefix text NOT NULL CHECK (char_length(token_prefix) BETWEEN 8 AND 16),
  scopes text[] NOT NULL DEFAULT ARRAY['inbox', 'send']::text[] CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['inbox', 'send']::text[]),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);
ALTER TABLE public.chat_bot_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_bot_tokens FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chat_bot_tokens_active ON public.chat_bot_tokens (bot_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.chat_bot_prompts (
  bot_account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  user_account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  prompted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_account_id, user_account_id),
  CHECK (bot_account_id <> user_account_id)
);
ALTER TABLE public.chat_bot_prompts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_bot_prompts FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chat_bot_events (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES public.chat_bots(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('dm', 'mention')),
  message_id bigint NOT NULL,
  actor_account_id text NOT NULL,
  channel text NOT NULL CHECK (char_length(channel) BETWEEN 1 AND 40),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bot_id, message_id, kind)
);
ALTER TABLE public.chat_bot_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_bot_events FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chat_bot_events_inbox ON public.chat_bot_events (bot_id, id);

CREATE TABLE IF NOT EXISTS public.chat_bot_sends (
  id bigserial PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES public.chat_bots(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chat_bot_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_bot_sends FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chat_bot_sends_recent ON public.chat_bot_sends (bot_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.chasterstrike_omerta_bot (
  bot text PRIMARY KEY CHECK (bot = 'ChasterStrike'),
  account_id text,
  username text,
  commands text NOT NULL DEFAULT 'paused' CHECK (commands IN ('enabled', 'paused')),
  health text NOT NULL DEFAULT 'unavailable' CHECK (health IN ('ready', 'paused', 'offline', 'unavailable')),
  last_tick_at timestamptz,
  last_event_id bigint NOT NULL DEFAULT 0 CHECK (last_event_id >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_omerta_bot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_omerta_bot FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_omerta_inbound (
  event_id text PRIMARY KEY CHECK (event_id ~ '^[0-9]{1,20}$'),
  channel text NOT NULL CHECK (channel IN ('dm', 'mention')),
  account_id text NOT NULL,
  command text NOT NULL CHECK (char_length(command) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_omerta_inbound ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_omerta_inbound FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_omerta_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL,
  steam_id text,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 800),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_omerta_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_omerta_feedback FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_omerta_feedback_recent ON public.chasterstrike_omerta_feedback (created_at);
