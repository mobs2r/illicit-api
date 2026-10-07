-- Riff Rush: community beat maps and ranked runs. Audio never reaches the
-- server; charts reference the player's own file by SHA-256.
CREATE TABLE IF NOT EXISTS public.rhythm_charts (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{16}$'),
  owner_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  artist text NOT NULL CHECK (char_length(artist) BETWEEN 1 AND 80),
  charter text NOT NULL DEFAULT '' CHECK (char_length(charter) <= 40),
  audio_sha256 text NOT NULL DEFAULT '' CHECK (audio_sha256 = '' OR audio_sha256 ~ '^[a-f0-9]{64}$'),
  audio_name text NOT NULL DEFAULT '',
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 1200000),
  bpm numeric(7,3) NOT NULL DEFAULT 120,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  chart jsonb NOT NULL,
  published boolean NOT NULL DEFAULT false,
  hidden boolean NOT NULL DEFAULT false,
  plays integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rhythm_charts_public_idx ON public.rhythm_charts (plays DESC, updated_at DESC) WHERE published AND NOT hidden;
CREATE INDEX IF NOT EXISTS rhythm_charts_owner_idx ON public.rhythm_charts (owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS public.rhythm_scores (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE,
  chart_id text NOT NULL CHECK (chart_id = 'demo' OR chart_id ~ '^[a-f0-9]{16}$'),
  steam_id text NOT NULL REFERENCES public.players(steam_id) ON DELETE CASCADE,
  difficulty text NOT NULL CHECK (difficulty IN ('expert', 'hard', 'medium', 'easy')),
  score integer NOT NULL CHECK (score >= 0),
  accuracy numeric(5,4) NOT NULL CHECK (accuracy BETWEEN 0 AND 1),
  hits integer NOT NULL CHECK (hits >= 0),
  total integer NOT NULL CHECK (total >= hits),
  max_streak integer NOT NULL CHECK (max_streak >= 0),
  stars smallint NOT NULL CHECK (stars BETWEEN 0 AND 5),
  full_combo boolean NOT NULL DEFAULT false,
  completed boolean NOT NULL DEFAULT true,
  input_device text NOT NULL DEFAULT 'keyboard' CHECK (input_device IN ('guitar', 'keyboard', 'touch')),
  reward numeric(20,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rhythm_scores_board_idx ON public.rhythm_scores (chart_id, difficulty, score DESC);
CREATE INDEX IF NOT EXISTS rhythm_scores_player_day_idx ON public.rhythm_scores (steam_id, created_at DESC);
ALTER TABLE public.rhythm_charts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rhythm_scores ENABLE ROW LEVEL SECURITY;
-- The server owns account authorization; direct Data API access is denied.
REVOKE ALL ON public.rhythm_charts, public.rhythm_scores FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rhythm_charts, public.rhythm_scores TO service_role;
-- Atlantis runs with a restricted login that receives explicit row access.
DO $rhythm_access$
DECLARE table_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'atlantis_runtime') THEN
    FOREACH table_name IN ARRAY ARRAY['rhythm_charts', 'rhythm_scores'] LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO atlantis_runtime', table_name);
      EXECUTE format('DROP POLICY IF EXISTS atlantis_server_access ON public.%I', table_name);
      EXECUTE format('CREATE POLICY atlantis_server_access ON public.%I TO atlantis_runtime USING (true) WITH CHECK (true)', table_name);
    END LOOP;
    GRANT USAGE, SELECT ON SEQUENCE public.rhythm_scores_id_seq TO atlantis_runtime;
  END IF;
END $rhythm_access$;
