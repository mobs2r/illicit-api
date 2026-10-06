CREATE TABLE IF NOT EXISTS public.chat_stream_rooms (
  channel text PRIMARY KEY CHECK (channel ~ '^room_[a-f0-9]{32}$'),
  owner_account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('twitch', 'kick')),
  provider_user_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS chat_stream_rooms_owner_idx ON public.chat_stream_rooms(owner_account_id);
CREATE TABLE IF NOT EXISTS public.chat_room_bans (
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('general', 'trade', 'nsfw') OR channel ~ '^room_[a-f0-9]{32}$'),
  banned_by text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT '',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, channel)
);
CREATE INDEX IF NOT EXISTS chat_room_bans_channel_idx ON public.chat_room_bans(channel, expires_at);
CREATE TABLE IF NOT EXISTS public.chat_moderation_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_account_id text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  target_account_id text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  channel text NOT NULL,
  action text NOT NULL CHECK (action IN ('hide', 'restore', 'ban', 'timeout', 'unban')),
  reason text NOT NULL DEFAULT '',
  message_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_moderation_audit_channel_time_idx ON public.chat_moderation_audit(channel, created_at DESC);
-- Existing databases predate the staff panel's 'restore' action; widen the check once.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_moderation_audit_action_check'
      AND conrelid = 'public.chat_moderation_audit'::regclass AND pg_get_constraintdef(oid) LIKE '%restore%') THEN
    ALTER TABLE public.chat_moderation_audit DROP CONSTRAINT IF EXISTS chat_moderation_audit_action_check;
    ALTER TABLE public.chat_moderation_audit ADD CONSTRAINT chat_moderation_audit_action_check
      CHECK (action IN ('hide', 'restore', 'ban', 'timeout', 'unban'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS chat_moderation_audit_target_idx ON public.chat_moderation_audit(target_account_id, id DESC);
ALTER TABLE public.chat_stream_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_room_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_moderation_audit ENABLE ROW LEVEL SECURITY;
-- The existing server owns custom account/session authorization; direct Data API access is denied.
REVOKE ALL ON public.chat_stream_rooms, public.chat_room_bans, public.chat_moderation_audit FROM PUBLIC, anon, authenticated;
ALTER TABLE public.chat_moderators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_bans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_moderators, public.chat_bans FROM PUBLIC, anon, authenticated;

