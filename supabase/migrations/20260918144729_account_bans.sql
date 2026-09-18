ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS banned_at timestamptz,
  ADD COLUMN IF NOT EXISTS ban_reason text,
  ADD COLUMN IF NOT EXISTS banned_by text REFERENCES public.players(steam_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_players_banned_at ON public.players (banned_at)
  WHERE banned_at IS NOT NULL AND deleted_at IS NULL;
