CREATE TABLE IF NOT EXISTS public.chasterstrike_x_bot (
  bot text PRIMARY KEY CHECK(bot='ChasterStrike'),
  grant_cipher text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_x_bot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_x_bot FROM PUBLIC,anon,authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_x_preferences (
  session_id text NOT NULL REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  chaster_user_id text NOT NULL,
  x_user_id text NOT NULL CHECK(x_user_id ~ '^[0-9]{1,25}$'),
  dm_enabled boolean NOT NULL DEFAULT false,
  public_enabled boolean NOT NULL DEFAULT false,
  dm_since timestamptz NOT NULL DEFAULT now(),
  public_since timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session_id,chaster_user_id)
);
ALTER TABLE public.chasterstrike_x_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_x_preferences FROM PUBLIC,anon,authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_x_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  recipient_user_id text NOT NULL,
  analysis_id text NOT NULL REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK(channel IN ('dm','public')),
  x_user_id text NOT NULL,
  revision bigint NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','preparing','sending','sent','unknown','cancelled','rejected','expired')),
  attempts integer NOT NULL DEFAULT 0,
  last_result text,
  provider_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY(session_id,recipient_user_id) REFERENCES public.chasterstrike_x_preferences(session_id,chaster_user_id) ON DELETE CASCADE,
  UNIQUE(session_id,recipient_user_id,analysis_id,channel)
);
ALTER TABLE public.chasterstrike_x_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_x_deliveries FROM PUBLIC,anon,authenticated;
CREATE UNIQUE INDEX IF NOT EXISTS chasterstrike_x_public_once ON public.chasterstrike_x_deliveries(analysis_id) WHERE channel='public';
CREATE INDEX IF NOT EXISTS chasterstrike_x_queue ON public.chasterstrike_x_deliveries(next_attempt_at) WHERE status='queued';
CREATE INDEX IF NOT EXISTS chasterstrike_x_preferences_fk ON public.chasterstrike_x_deliveries(session_id,recipient_user_id);
CREATE INDEX IF NOT EXISTS chasterstrike_x_analysis ON public.chasterstrike_x_deliveries(analysis_id);
