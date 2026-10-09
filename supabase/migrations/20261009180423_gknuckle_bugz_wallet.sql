ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS gknuckle_bugz integer NOT NULL DEFAULT 0;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'players_gknuckle_bugz_range'
      AND conrelid = 'public.players'::regclass
  ) THEN
    ALTER TABLE public.players ADD CONSTRAINT players_gknuckle_bugz_range
      CHECK (gknuckle_bugz BETWEEN 0 AND 999);
  END IF;
END
$migration$;

CREATE TABLE IF NOT EXISTS public.gknuckle_bugz_events (
  event_id text PRIMARY KEY CHECK (char_length(event_id) BETWEEN 8 AND 160),
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  steam_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cash_in', 'save')),
  amount integer NOT NULL DEFAULT 0,
  bugz_before integer NOT NULL CHECK (bugz_before BETWEEN 0 AND 999),
  bugz_after integer NOT NULL CHECK (bugz_after BETWEEN 0 AND 999),
  coins_awarded numeric(20,3) NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gknuckle_bugz_events_account_created
  ON public.gknuckle_bugz_events(account_id, created_at DESC);

ALTER TABLE public.gknuckle_bugz_events ENABLE ROW LEVEL SECURITY;
