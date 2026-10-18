-- Timed effects use expiry, not a use counter. Older deployments imposed NOT NULL.
ALTER TABLE active_effects ALTER COLUMN remaining_uses DROP NOT NULL;
COMMENT ON COLUMN active_effects.remaining_uses IS 'NULL for time-limited effects; positive count for use-limited effects.';
