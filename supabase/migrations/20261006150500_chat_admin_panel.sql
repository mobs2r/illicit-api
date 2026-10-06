-- Staff chat moderation panel: audit restores of hidden messages and look up a player's history.
ALTER TABLE public.chat_moderation_audit DROP CONSTRAINT IF EXISTS chat_moderation_audit_action_check;
ALTER TABLE public.chat_moderation_audit ADD CONSTRAINT chat_moderation_audit_action_check
  CHECK (action IN ('hide', 'restore', 'ban', 'timeout', 'unban'));
CREATE INDEX IF NOT EXISTS chat_moderation_audit_target_idx ON public.chat_moderation_audit(target_account_id, id DESC);
