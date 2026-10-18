CREATE TABLE IF NOT EXISTS public.chess_rooms (
 id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{18}$'),
 white_id text NOT NULL, black_id text,
 white_profile jsonb NOT NULL, black_profile jsonb,
 pgn text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','playing','finished')),
 result text NOT NULL DEFAULT '',
 white_ms integer NOT NULL DEFAULT 600000 CHECK (white_ms>=0),
 black_ms integer NOT NULL DEFAULT 600000 CHECK (black_ms>=0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (black_id IS NULL OR black_id<>white_id)
);
CREATE INDEX IF NOT EXISTS chess_waiting_owner ON public.chess_rooms(white_id,created_at DESC) WHERE status='waiting';
-- A new coordinate space preserves the original 96x96 board and its receipts.
CREATE TABLE IF NOT EXISTS public.place_world_pixels (
 x integer NOT NULL CHECK (x BETWEEN 0 AND 3071999),
 y integer NOT NULL CHECK (y BETWEEN 0 AND 3071999),
 region_x integer GENERATED ALWAYS AS (x/1500) STORED,
 region_y integer GENERATED ALWAYS AS (y/1500) STORED,
 color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'),
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(x,y)
);
CREATE INDEX IF NOT EXISTS place_world_region ON public.place_world_pixels(region_x,region_y,x,y);
CREATE TABLE IF NOT EXISTS public.place_world_receipts (
 steam_id text NOT NULL, receipt uuid NOT NULL,
 x integer NOT NULL CHECK (x BETWEEN 0 AND 3071999),
 y integer NOT NULL CHECK (y BETWEEN 0 AND 3071999),
 color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'), previous_color text,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(steam_id,receipt)
);
ALTER TABLE public.chess_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_world_pixels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_world_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chess_rooms,public.place_world_pixels,public.place_world_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.chess_rooms,public.place_world_pixels,public.place_world_receipts TO service_role;
