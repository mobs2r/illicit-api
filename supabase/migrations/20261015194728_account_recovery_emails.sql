CREATE TABLE IF NOT EXISTS public.account_recovery_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  email text NOT NULL,
  email_normalized text NOT NULL,
  verified_at timestamptz,
  verification_hash text,
  expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, email_normalized)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_emails_verified
  ON public.account_recovery_emails(email_normalized) WHERE verified_at IS NOT NULL;
ALTER TABLE public.account_recovery_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_recovery_emails FROM anon, authenticated;
