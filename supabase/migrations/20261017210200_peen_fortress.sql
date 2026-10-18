CREATE TABLE IF NOT EXISTS public.peen_fortress_rules (
  account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.peen_fortress_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.peen_fortress_rules FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.peen_fortress_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  source text NOT NULL CHECK (source IN ('logs_tf', 'demos_tf', 'upload', 'bridge')),
  external_id text NOT NULL,
  map_name text,
  played_at timestamptz,
  demo_sha256 text,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stats) = 'object'),
  plan jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(plan) = 'object'),
  action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'awaiting_parse', 'awaiting_approval', 'applied', 'partial', 'failed', 'skipped')),
  applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(applied_actions) = 'array'),
  action_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  UNIQUE (account_id, source, external_id)
);
ALTER TABLE public.peen_fortress_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.peen_fortress_matches FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS peen_fortress_matches_session ON public.peen_fortress_matches(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS peen_fortress_matches_account ON public.peen_fortress_matches(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.peen_fortress_cursors (
  steam_id text PRIMARY KEY CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  last_log_id bigint NOT NULL DEFAULT 0,
  last_demo_id bigint NOT NULL DEFAULT 0,
  last_polled_at timestamptz
);
ALTER TABLE public.peen_fortress_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.peen_fortress_cursors FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.peen_fortress_bridge_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id bigint NOT NULL UNIQUE,
  session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
  ignored boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.peen_fortress_bridge_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.peen_fortress_bridge_events FROM PUBLIC, anon, authenticated;
