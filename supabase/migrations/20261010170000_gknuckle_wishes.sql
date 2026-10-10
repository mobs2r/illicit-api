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

-- Silver, gold and xenium roaches bank apart from plain ones (gknuckle_bugz)
-- because the MiLL pays more for them.
ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS gknuckle_roach_silver integer NOT NULL DEFAULT 0 CHECK (gknuckle_roach_silver BETWEEN 0 AND 999),
  ADD COLUMN IF NOT EXISTS gknuckle_roach_gold integer NOT NULL DEFAULT 0 CHECK (gknuckle_roach_gold BETWEEN 0 AND 999),
  ADD COLUMN IF NOT EXISTS gknuckle_roach_xenium integer NOT NULL DEFAULT 0 CHECK (gknuckle_roach_xenium BETWEEN 0 AND 999);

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
