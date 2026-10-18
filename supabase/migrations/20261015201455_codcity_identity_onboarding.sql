CREATE TABLE IF NOT EXISTS public.codcity_identity_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_hash text UNIQUE,
  session_hash text UNIQUE,
  client_state_hash text NOT NULL,
  identity_cipher text,
  account_id text REFERENCES public.players(steam_id) ON DELETE CASCADE,
  password_verified_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_codcity_identity_intents_expiry ON public.codcity_identity_intents(expires_at);
CREATE INDEX IF NOT EXISTS idx_codcity_identity_intents_account ON public.codcity_identity_intents(account_id);
ALTER TABLE public.codcity_identity_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.codcity_identity_intents FROM anon, authenticated;
