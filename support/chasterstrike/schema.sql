CREATE TABLE IF NOT EXISTS public.chasterstrike_steam_identities (
  chaster_user_id text PRIMARY KEY,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_steam_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_steam_identities FROM PUBLIC, anon, authenticated;
ALTER TABLE public.chasterstrike_demo_logs DROP CONSTRAINT IF EXISTS chasterstrike_demo_logs_action_status_check;
ALTER TABLE public.chasterstrike_demo_logs ADD CONSTRAINT chasterstrike_demo_logs_action_status_check
  CHECK (action_status IN ('pending','processing','review','applied','partial','failed','skipped'));
ALTER TABLE public.chasterstrike_demo_logs ADD COLUMN IF NOT EXISTS public_feed boolean NOT NULL DEFAULT false;
ALTER TABLE public.chasterstrike_demo_logs ADD COLUMN IF NOT EXISTS public_identity boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS public.chasterstrike_extension_preferences (
  session_id text PRIMARY KEY,
  holder_id text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_extension_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_extension_preferences FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_preferences_holder ON public.chasterstrike_extension_preferences(holder_id);

CREATE TABLE IF NOT EXISTS public.chasterstrike_notification_preferences (
  session_id text PRIMARY KEY REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  chaster_user_id text NOT NULL,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  enabled boolean NOT NULL DEFAULT false,
  discreet boolean NOT NULL DEFAULT true,
  performance boolean NOT NULL DEFAULT true,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_notification_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_notification_preferences FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.chasterstrike_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL REFERENCES public.chasterstrike_notification_preferences(session_id) ON DELETE CASCADE,
  analysis_id text NOT NULL REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('review', 'result')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','unknown','cancelled','expired','rejected')),
  attempts integer NOT NULL DEFAULT 0,
  last_result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  sent_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, analysis_id, phase)
);
ALTER TABLE public.chasterstrike_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_notifications FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_notifications_queue ON public.chasterstrike_notifications(next_attempt_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS chasterstrike_notifications_analysis ON public.chasterstrike_notifications(analysis_id);
CREATE INDEX IF NOT EXISTS chasterstrike_notifications_session_time ON public.chasterstrike_notifications(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS chasterstrike_demo_notifications_lookup ON public.chasterstrike_demo_logs(chaster_lock_id, analyzed_at) WHERE source_type='share_code';

CREATE TABLE IF NOT EXISTS public.chasterstrike_card_preferences (
  session_id text NOT NULL REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  chaster_user_id text NOT NULL,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  enabled boolean NOT NULL DEFAULT false,
  discreet boolean NOT NULL DEFAULT true,
  performance boolean NOT NULL DEFAULT true,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session_id,chaster_user_id)
);
ALTER TABLE public.chasterstrike_card_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chasterstrike_card_preferences ADD COLUMN IF NOT EXISTS identity_only boolean NOT NULL DEFAULT false;
ALTER TABLE public.chasterstrike_card_preferences ADD COLUMN IF NOT EXISTS share_connection boolean NOT NULL DEFAULT false;
ALTER TABLE public.chasterstrike_card_preferences ADD COLUMN IF NOT EXISTS public_feed boolean NOT NULL DEFAULT false;
ALTER TABLE public.chasterstrike_card_preferences ADD COLUMN IF NOT EXISTS notification_options jsonb NOT NULL DEFAULT '{}'::jsonb;
REVOKE ALL ON public.chasterstrike_card_preferences FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS public.chasterstrike_card_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  recipient_user_id text NOT NULL,
  analysis_id text NOT NULL REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('review','result')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','unknown','cancelled','expired','rejected')),
  attempts integer NOT NULL DEFAULT 0,
  last_result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  sent_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(session_id,recipient_user_id) REFERENCES public.chasterstrike_card_preferences(session_id,chaster_user_id) ON DELETE CASCADE,
  UNIQUE(session_id,recipient_user_id,analysis_id,phase)
);
ALTER TABLE public.chasterstrike_card_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chasterstrike_card_deliveries ADD COLUMN IF NOT EXISTS retry_requested_at timestamptz;
REVOKE ALL ON public.chasterstrike_card_deliveries FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_card_queue ON public.chasterstrike_card_deliveries(next_attempt_at) WHERE status='queued';
CREATE INDEX IF NOT EXISTS chasterstrike_card_recipient ON public.chasterstrike_card_deliveries(session_id,recipient_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS chasterstrike_card_analysis ON public.chasterstrike_card_deliveries(analysis_id);
CREATE INDEX IF NOT EXISTS chasterstrike_card_steam ON public.chasterstrike_card_preferences(steam_id);

CREATE TABLE IF NOT EXISTS public.chasterstrike_bot_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  lock_id text NOT NULL,
  recipient_user_id text NOT NULL,
  steam_id text NOT NULL CHECK (steam_id ~ '^7656119[0-9]{10}$'),
  analysis_id text REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'notice' CHECK (kind IN ('notice','dispute')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1500),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','unknown','cancelled','expired','rejected')),
  attempts integer NOT NULL DEFAULT 0,
  last_result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  sent_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  dedupe_key text NOT NULL UNIQUE
);
ALTER TABLE public.chasterstrike_bot_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chasterstrike_bot_messages ADD COLUMN IF NOT EXISTS preference_key text;
REVOKE ALL ON public.chasterstrike_bot_messages FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_bot_messages_queue ON public.chasterstrike_bot_messages(next_attempt_at) WHERE status='queued';
CREATE INDEX IF NOT EXISTS chasterstrike_bot_messages_recipient ON public.chasterstrike_bot_messages(recipient_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.chasterstrike_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id text NOT NULL REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  lock_id text NOT NULL,
  wearer_account_id text NOT NULL,
  wearer_chaster_user_id text NOT NULL,
  keyholder_chaster_user_id text,
  scope text NOT NULL CHECK (scope IN ('match','round','kill')),
  round_number integer,
  event_index integer,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','allowed','rejected')),
  decision_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
ALTER TABLE public.chasterstrike_disputes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_disputes FROM PUBLIC, anon, authenticated;
CREATE UNIQUE INDEX IF NOT EXISTS chasterstrike_disputes_pending_analysis
  ON public.chasterstrike_disputes(analysis_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS chasterstrike_disputes_holder_queue
  ON public.chasterstrike_disputes(keyholder_chaster_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS chasterstrike_disputes_wearer_history
  ON public.chasterstrike_disputes(wearer_chaster_user_id, created_at DESC);
INSERT INTO public.chasterstrike_card_preferences(session_id,chaster_user_id,steam_id,enabled,discreet,performance,enabled_at,updated_at)
SELECT session_id,chaster_user_id,steam_id,enabled,discreet,performance,enabled_at,updated_at FROM public.chasterstrike_notification_preferences ON CONFLICT DO NOTHING;
INSERT INTO public.chasterstrike_card_deliveries(id,session_id,recipient_user_id,analysis_id,phase,status,attempts,last_result,created_at,attempted_at,sent_at,next_attempt_at)
SELECT n.id,n.session_id,p.chaster_user_id,n.analysis_id,n.phase,n.status,n.attempts,n.last_result,n.created_at,n.attempted_at,n.sent_at,n.next_attempt_at
FROM public.chasterstrike_notifications n JOIN public.chasterstrike_notification_preferences p USING(session_id) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.chasterstrike_card_links (
  token_hash text PRIMARY KEY,
  session_id text NOT NULL REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  recipient_user_id text NOT NULL,
  steam_id text NOT NULL,
  analysis_id text NOT NULL REFERENCES public.chasterstrike_demo_logs(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('notification','command')),
  expires_at timestamptz NOT NULL DEFAULT now()+INTERVAL '2 days'
);
ALTER TABLE public.chasterstrike_card_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_card_links FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_card_links_expiry ON public.chasterstrike_card_links(expires_at);
CREATE INDEX IF NOT EXISTS chasterstrike_card_links_session ON public.chasterstrike_card_links(session_id);
CREATE INDEX IF NOT EXISTS chasterstrike_card_links_analysis ON public.chasterstrike_card_links(analysis_id);

CREATE TABLE IF NOT EXISTS public.chasterstrike_contracts (
  account_id text PRIMARY KEY,
  contract jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(contract) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_contracts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_contracts FROM PUBLIC, anon, authenticated;
ALTER TABLE public.chasterstrike_demo_logs ADD COLUMN IF NOT EXISTS relief_reserved_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_chasterstrike_relief_reservations
  ON public.chasterstrike_demo_logs(account_id, relief_reserved_at) WHERE relief_reserved_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.chasterstrike_principals (
  id text PRIMARY KEY,
  omerta_account_id text UNIQUE REFERENCES public.players(steam_id) ON DELETE CASCADE,
  chaster_user_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((omerta_account_id IS NOT NULL AND id = omerta_account_id AND chaster_user_id IS NULL)
    OR (omerta_account_id IS NULL AND chaster_user_id IS NOT NULL AND id = 'chaster:' || chaster_user_id))
);
ALTER TABLE public.chasterstrike_principals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_principals FROM PUBLIC, anon, authenticated;

INSERT INTO public.chasterstrike_principals (id, omerta_account_id)
SELECT DISTINCT player.steam_id, player.steam_id FROM public.players player
WHERE player.steam_id IN (
  SELECT account_id FROM public.chasterstrike_demo_logs
  UNION SELECT account_id FROM public.chasterstrike_share_codes
  UNION SELECT account_id FROM public.chasterstrike_steam_connections
  UNION SELECT account_id FROM public.chasterstrike_extension_sessions
) ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.chasterstrike_register_legacy_principal()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.chasterstrike_principals (id, omerta_account_id)
    SELECT steam_id, steam_id FROM public.players WHERE steam_id = NEW.account_id
    ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.chasterstrike_register_legacy_principal() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE table_name text; fk_name text; delete_action text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['chasterstrike_demo_logs', 'chasterstrike_share_codes', 'chasterstrike_steam_connections', 'chasterstrike_extension_sessions'] LOOP
    fk_name := table_name || '_account_id_fkey';
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fk_name AND conrelid = ('public.' || table_name)::regclass AND confrelid = 'public.players'::regclass) THEN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', table_name, fk_name);
      delete_action := CASE WHEN table_name = 'chasterstrike_extension_sessions' THEN 'SET NULL' ELSE 'CASCADE' END;
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (account_id) REFERENCES public.chasterstrike_principals(id) ON DELETE %s', table_name, fk_name, delete_action);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'chasterstrike_register_principal' AND tgrelid = ('public.' || table_name)::regclass) THEN
      EXECUTE format('CREATE TRIGGER chasterstrike_register_principal BEFORE INSERT OR UPDATE OF account_id ON public.%I FOR EACH ROW EXECUTE FUNCTION public.chasterstrike_register_legacy_principal()', table_name);
    END IF;
  END LOOP;
END;
$$;

-- New-lock card defaults and restart-safe Steam invitations; never overwrite opt-outs.
ALTER TABLE public.chasterstrike_card_preferences ALTER COLUMN enabled SET DEFAULT true;
CREATE TABLE IF NOT EXISTS public.chasterstrike_bot_onboarding (
  session_id text PRIMARY KEY REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','done')),
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_bot_onboarding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_bot_onboarding FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_onboarding_pending ON public.chasterstrike_bot_onboarding(next_attempt_at) WHERE status='queued';
CREATE TABLE IF NOT EXISTS public.chasterstrike_friend_requests (
  steam_id text PRIMARY KEY CHECK(steam_id ~ '^7656119[0-9]{10}$'),
  session_id text NOT NULL REFERENCES public.chasterstrike_extension_sessions(session_id) ON DELETE CASCADE,
  chaster_user_id text NOT NULL,
  lock_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','ready','blocked','cancelled','unknown')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.chasterstrike_friend_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chasterstrike_friend_requests FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS chasterstrike_friend_requests_pending ON public.chasterstrike_friend_requests(next_attempt_at) WHERE status='queued';
CREATE INDEX IF NOT EXISTS chasterstrike_friend_requests_session ON public.chasterstrike_friend_requests(session_id);
CREATE INDEX IF NOT EXISTS chasterstrike_shared_matches ON public.chasterstrike_demo_logs(analyzed_at DESC,id DESC)
  WHERE public_feed=true AND action_status IN ('applied','partial','skipped');
