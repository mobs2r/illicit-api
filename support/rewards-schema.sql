-- Additive installation for Omerta Rewards v1. Safe to apply before deploying.
-- App accounts use players.steam_id (including OAuth account IDs), not auth.uid().
CREATE TABLE IF NOT EXISTS public.reward_claims (
  steam_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('daily','achievement')),
  period text NOT NULL,
  reward_id text NOT NULL,
  coins numeric(20,3) NOT NULL CHECK (coins >= 0 AND coins <= 250),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id,kind,period,reward_id),
  CHECK ((kind='achievement' AND period='lifetime') OR (kind='daily' AND period ~ '^\d{4}-\d{2}-\d{2}$'))
);
ALTER TABLE public.reward_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reward_claims FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.reward_claims IS 'Private server-only reward receipts; coin credit and receipt commit atomically. No client write policies.';
