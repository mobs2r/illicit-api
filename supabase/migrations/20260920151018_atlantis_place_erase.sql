-- Atlantis keeps its one existing all-ages canvas. Erasing is represented in
-- receipts without changing the live pixel key or creating another map.
ALTER TABLE public.place_world_receipts
  DROP CONSTRAINT IF EXISTS place_world_receipts_color_check;
ALTER TABLE public.place_world_receipts
  ADD CONSTRAINT place_world_receipts_color_check
  CHECK (color ~ '^#[0-9A-F]{6}$' OR color = 'transparent');
