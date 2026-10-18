-- Additive: retain lifetime XP, old drops and every inventory instance.
ALTER TABLE public.codcity_progress ADD COLUMN IF NOT EXISTS prestige integer NOT NULL DEFAULT 0 CHECK (prestige >= 0);
ALTER TABLE public.codcity_progress ADD COLUMN IF NOT EXISTS prestige_xp bigint NOT NULL DEFAULT 0 CHECK (prestige_xp >= 0);
CREATE TABLE IF NOT EXISTS public.codcity_prestige_awards (
  account_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  prestige integer NOT NULL CHECK (prestige > 0),
  item_id text NOT NULL,
  instance_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, prestige)
);
ALTER TABLE public.codcity_prestige_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.codcity_prestige_awards FROM anon, authenticated;
