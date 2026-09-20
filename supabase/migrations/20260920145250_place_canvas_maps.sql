-- Existing world artwork remains on the public, all-ages canvas.
ALTER TABLE public.place_world_pixels
  ADD COLUMN canvas text NOT NULL DEFAULT 'main'
  CONSTRAINT place_world_pixels_canvas_check CHECK (canvas IN ('main', 'adult'));
ALTER TABLE public.place_world_receipts
  ADD COLUMN canvas text NOT NULL DEFAULT 'main'
  CONSTRAINT place_world_receipts_canvas_check CHECK (canvas IN ('main', 'adult'));

ALTER TABLE public.place_world_pixels DROP CONSTRAINT place_world_pixels_pkey;
ALTER TABLE public.place_world_pixels ADD PRIMARY KEY (canvas, x, y);

ALTER TABLE public.place_world_receipts
  DROP CONSTRAINT IF EXISTS place_world_receipts_color_check;
ALTER TABLE public.place_world_receipts
  ADD CONSTRAINT place_world_receipts_color_check
  CHECK (color ~ '^#[0-9A-F]{6}$' OR color = 'transparent');

DROP INDEX IF EXISTS public.place_world_region;
CREATE INDEX place_world_region
  ON public.place_world_pixels (canvas, region_x, region_y, x, y);
DROP INDEX IF EXISTS public.place_world_receipt_pixel_recent;
CREATE INDEX place_world_receipt_pixel_recent
  ON public.place_world_receipts (canvas, x, y, created_at DESC)
  INCLUDE (steam_id, color);
DROP INDEX IF EXISTS public.place_world_receipt_artist_color;
CREATE INDEX place_world_receipt_artist_color
  ON public.place_world_receipts (canvas, steam_id, color);

-- The tables stay service-role-only; the HTTP routes enforce adult proof.
ALTER TABLE public.place_world_pixels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_world_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.place_world_pixels, public.place_world_receipts
  FROM PUBLIC, anon, authenticated;
