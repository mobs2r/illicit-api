-- Pachinko drop ledger: one row per paid ball, keyed by the public drop ID
-- (pb-<time>-<seq>). The bet reservation inserts the row in the same
-- transaction that debits the stake, and the settle path flips it from
-- 'reserved' to 'settled' (or the recovery sweep to 'refunded') with a
-- conditional UPDATE, so a payout can never be applied twice and a drop
-- that loses its in-memory ball (restart, deadlock, expiry) is reconciled
-- instead of lost. The public bet transcript in the Pachinko mini feed
-- reads only the columns the shared feed already shows.
--
-- HELD: listed in HELD_MIGRATIONS and not applied by `npm run migrate`
-- until the owner approves. server.js checks for the table at boot and
-- runs without the ledger (no transcript, no restart recovery) when it is
-- missing.
--
-- No foreign key to players: adding one locks players (the hottest table)
-- while it validates, and ledger history should outlive a deleted account.
-- steam_id is indexed instead; the public transcript hides bets whose
-- player is missing or deleted.

CREATE TABLE IF NOT EXISTS pachinko_drops (
  drop_id text PRIMARY KEY,
  batch_id text NOT NULL,
  steam_id text NOT NULL,
  client_id text,
  owner_name text,
  item_id text,
  social boolean NOT NULL DEFAULT true,
  bet numeric(20,3) NOT NULL CHECK (bet > 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'settled', 'refunded')),
  board_id text,
  slot smallint,
  multiplier numeric(10,3),
  payout numeric(20,3),
  item_reward_id text,
  item_reward_kind text,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  -- Heartbeat from settle retries (written outside the settle transaction).
  -- The recovery sweep skips drops touched recently, so it cannot refund a
  -- drop another container is still retrying.
  last_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_pachinko_drops_batch
  ON pachinko_drops (batch_id, created_at, drop_id);
CREATE INDEX IF NOT EXISTS idx_pachinko_drops_reserved
  ON pachinko_drops (created_at)
  WHERE status = 'reserved';
CREATE INDEX IF NOT EXISTS idx_pachinko_drops_steam_created
  ON pachinko_drops (steam_id, created_at DESC);

-- Server-only table: no anon/authenticated access through the Data API.
ALTER TABLE pachinko_drops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pachinko_drops FROM anon, authenticated;
