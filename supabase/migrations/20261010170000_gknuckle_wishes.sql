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
  kind text NOT NULL CHECK (kind IN ('item', 'perk', 'boost', 'curse')),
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

-- Odds wishes (boost or curse an item) and the roach mill came after the
-- first version; widen the checks on tables that already exist.
DO $gkwishes$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.gknuckle_wishes'::regclass AND conname = 'gknuckle_wishes_kind_check'
      AND pg_get_constraintdef(oid) LIKE '%boost%'
  ) THEN
    ALTER TABLE public.gknuckle_wishes DROP CONSTRAINT IF EXISTS gknuckle_wishes_kind_check;
    ALTER TABLE public.gknuckle_wishes ADD CONSTRAINT gknuckle_wishes_kind_check
      CHECK (kind IN ('item', 'perk', 'boost', 'curse'));
  END IF;
  IF to_regclass('public.gknuckle_bugz_events') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.gknuckle_bugz_events'::regclass AND conname = 'gknuckle_bugz_events_kind_check'
      AND pg_get_constraintdef(oid) LIKE '%mill%'
  ) THEN
    ALTER TABLE public.gknuckle_bugz_events DROP CONSTRAINT IF EXISTS gknuckle_bugz_events_kind_check;
    ALTER TABLE public.gknuckle_bugz_events ADD CONSTRAINT gknuckle_bugz_events_kind_check
      CHECK (kind IN ('cash_in', 'save', 'mill'));
  END IF;
END
$gkwishes$;

-- WiSHES odds votes: every player can spend COiNS to push an item's (or a
-- perk's) odds up or down for everyone. The portal turns the recent net
-- coins into a %; this table is the ledger.
CREATE TABLE IF NOT EXISTS public.gknuckle_odds_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE CHECK (char_length(request_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  pool text NOT NULL CHECK (pool ~ '^[a-z0-9_-]{1,24}$'),
  entry_id text NOT NULL CHECK (entry_id ~ '^[a-z0-9_-]{1,40}$'),
  direction smallint NOT NULL CHECK (direction IN (-1, 1)),
  coins numeric(20,3) NOT NULL CHECK (coins > 0 AND coins <= 100000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gknuckle_odds_votes_recent ON public.gknuckle_odds_votes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gknuckle_odds_votes_account ON public.gknuckle_odds_votes(account_id, created_at DESC);
ALTER TABLE public.gknuckle_odds_votes ENABLE ROW LEVEL SECURITY;
