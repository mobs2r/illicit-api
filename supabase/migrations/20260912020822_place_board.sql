CREATE TABLE IF NOT EXISTS place_pixels (
 x smallint NOT NULL CHECK (x BETWEEN 0 AND 95),
 y smallint NOT NULL CHECK (y BETWEEN 0 AND 95),
 color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (x,y)
);
CREATE TABLE IF NOT EXISTS place_receipts (
 steam_id text NOT NULL,
 receipt uuid NOT NULL,
 x smallint NOT NULL CHECK (x BETWEEN 0 AND 95),
 y smallint NOT NULL CHECK (y BETWEEN 0 AND 95),
 color text NOT NULL CHECK (color ~ '^#[0-9A-F]{6}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (steam_id,receipt)
);
ALTER TABLE place_pixels ENABLE ROW LEVEL SECURITY;
ALTER TABLE place_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON place_pixels,place_receipts FROM PUBLIC,anon,authenticated;
-- Only the trusted server accesses these tables; no browser Data API policies.
GRANT SELECT,INSERT,UPDATE,DELETE ON place_pixels,place_receipts TO service_role;
