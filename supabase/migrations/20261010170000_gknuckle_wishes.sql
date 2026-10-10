-- gKnuckle WiSHES: players spend COiNS on gk.style to wish for a vending
-- machine item or a computer perk; the game server hands it over on their
-- next run. Coins move once per request_id, and a pending wish can be
-- cancelled for a refund.
CREATE TABLE IF NOT EXISTS public.gknuckle_wishes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE CHECK (char_length(request_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  wish_id text NOT NULL CHECK (wish_id ~ '^[a-z0-9_-]{1,40}$'),
  kind text NOT NULL CHECK (kind IN ('item', 'perk')),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  cost numeric(20,3) NOT NULL CHECK (cost > 0 AND cost <= 100000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'cancelled')),
  run_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_gknuckle_wishes_account_status
  ON public.gknuckle_wishes(account_id, status, created_at DESC);

ALTER TABLE public.gknuckle_wishes ENABLE ROW LEVEL SECURITY;
