-- Preserve the live all-ages canvas and its existing (x,y) conflict key.
-- A separate table lets this migration run before the application update.
CREATE TABLE IF NOT EXISTS public.place_world_adult_pixels (
  x integer NOT NULL CHECK (x BETWEEN 0 AND 3071999),
  y integer NOT NULL CHECK (y BETWEEN 0 AND 3071999),
  region_x integer GENERATED ALWAYS AS (x/1500) STORED,
  region_y integer GENERATED ALWAYS AS (y/1500) STORED,
  color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (x,y)
);
CREATE INDEX IF NOT EXISTS place_world_adult_region
  ON public.place_world_adult_pixels(region_x,region_y,x,y);

CREATE TABLE IF NOT EXISTS public.place_world_adult_receipts (
  steam_id text NOT NULL,
  receipt uuid NOT NULL,
  x integer NOT NULL CHECK (x BETWEEN 0 AND 3071999),
  y integer NOT NULL CHECK (y BETWEEN 0 AND 3071999),
  color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$' OR color = 'transparent'),
  previous_color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (steam_id,receipt)
);
CREATE INDEX IF NOT EXISTS place_world_adult_receipt_pixel_recent
  ON public.place_world_adult_receipts(x,y,created_at DESC) INCLUDE (steam_id,color);
CREATE INDEX IF NOT EXISTS place_world_adult_receipt_artist_color
  ON public.place_world_adult_receipts(steam_id,color);

-- Main-canvas erasing is additive and does not affect old six-digit writes.
ALTER TABLE public.place_world_receipts
  DROP CONSTRAINT IF EXISTS place_world_receipts_color_check;
ALTER TABLE public.place_world_receipts
  ADD CONSTRAINT place_world_receipts_color_check
  CHECK (color ~ '^#[0-9A-F]{6}$' OR color = 'transparent');

ALTER TABLE public.place_world_adult_pixels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_world_adult_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.place_world_adult_pixels, public.place_world_adult_receipts
  FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.place_world_adult_pixels,
  public.place_world_adult_receipts TO service_role;
