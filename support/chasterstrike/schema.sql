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
