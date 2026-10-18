CREATE TABLE IF NOT EXISTS public.chat_user_blocks (
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, target_id),
  CHECK (account_id <> target_id)
);
CREATE INDEX IF NOT EXISTS chat_user_blocks_target_idx ON public.chat_user_blocks(target_id, account_id);
CREATE TABLE IF NOT EXISTS public.chat_user_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reporter_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('harassment','hate','spam','sexual','violence','other')),
  details text NOT NULL CHECK (char_length(details) BETWEEN 5 AND 1500),
  message_id bigint,
  evidence text NOT NULL DEFAULT '',
  channel text NOT NULL DEFAULT 'general',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  reviewed_by text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (reporter_id, target_id),
  CHECK (reporter_id <> target_id)
);
CREATE INDEX IF NOT EXISTS chat_user_reports_queue_idx ON public.chat_user_reports(status, created_at);
CREATE INDEX IF NOT EXISTS chat_user_reports_target_idx ON public.chat_user_reports(target_id);
CREATE INDEX IF NOT EXISTS chat_user_reports_reviewer_idx ON public.chat_user_reports(reviewed_by);
ALTER TABLE public.chat_user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_user_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_user_blocks, public.chat_user_reports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.chat_user_reports_id_seq FROM PUBLIC, anon, authenticated;
