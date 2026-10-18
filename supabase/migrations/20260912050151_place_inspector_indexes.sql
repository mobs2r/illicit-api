-- Read-only inspector access paths. No grants, tables, policies or economy changes.
CREATE INDEX IF NOT EXISTS place_world_receipt_pixel_recent
  ON public.place_world_receipts (x,y,created_at DESC) INCLUDE (steam_id,color);
CREATE INDEX IF NOT EXISTS place_world_receipt_artist_color
  ON public.place_world_receipts (steam_id,color);
