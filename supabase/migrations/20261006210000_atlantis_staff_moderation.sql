-- Atlantis only (ojryqdfdjhkflrbjpagn). Apply with an administrator connection;
-- atlantis_runtime cannot run DDL. Never apply to Omerta.
-- 1. Staff chat panel: audit restores of hidden messages and look up a player's history.
ALTER TABLE public.chat_moderation_audit DROP CONSTRAINT IF EXISTS chat_moderation_audit_action_check;
ALTER TABLE public.chat_moderation_audit ADD CONSTRAINT chat_moderation_audit_action_check
  CHECK (action IN ('hide', 'restore', 'ban', 'timeout', 'unban'));
CREATE INDEX IF NOT EXISTS chat_moderation_audit_target_idx ON public.chat_moderation_audit(target_account_id, id DESC);

-- 2. Place cleanup log. Clears delete live pixels only; receipts stay as history.
CREATE TABLE IF NOT EXISTS public.place_moderation_audit (
  id bigserial PRIMARY KEY,
  actor_account_id text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  target_account_id text REFERENCES public.players(steam_id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('clear_region', 'clear_player')),
  x0 integer, y0 integer, x1 integer, y1 integer,
  pixels integer NOT NULL DEFAULT 0,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.place_moderation_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.place_moderation_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.place_moderation_audit TO atlantis_runtime;
GRANT USAGE, SELECT ON SEQUENCE public.place_moderation_audit_id_seq TO atlantis_runtime;
DROP POLICY IF EXISTS atlantis_server_access ON public.place_moderation_audit;
CREATE POLICY atlantis_server_access ON public.place_moderation_audit TO atlantis_runtime USING (true) WITH CHECK (true);
