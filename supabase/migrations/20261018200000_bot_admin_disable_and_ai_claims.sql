-- Admin disable flag and AI spend claims.
-- Apply with: psql -1 -v ON_ERROR_STOP=1
-- Idempotent. Unqualified names follow search_path. Do not schema-qualify them.

SELECT set_config('lock_timeout','3s',true);

ALTER TABLE chat_bots
  ADD COLUMN IF NOT EXISTS admin_disabled_at timestamptz,
  ADD COLUMN IF NOT EXISTS admin_disabled_by text,
  ADD COLUMN IF NOT EXISTS admin_disabled_reason text;

CREATE TABLE IF NOT EXISTS chat_bot_ai_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  cents integer NOT NULL CHECK (cents > 0),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'sent', 'settled', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
REVOKE ALL ON TABLE chat_bot_ai_claims FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS chat_bot_ai_claims_open ON chat_bot_ai_claims (created_at) WHERE status IN ('held', 'sent');

ALTER TABLE chat_bot_ai_claims ENABLE ROW LEVEL SECURITY;

-- The limited omerta_app role, once it exists, can use this table. No DDL grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON chat_bot_ai_claims TO omerta_app';
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE policyname = 'chat_bot_ai_claims_app' AND tablename = 'chat_bot_ai_claims'
    ) THEN
      EXECUTE 'CREATE POLICY chat_bot_ai_claims_app ON chat_bot_ai_claims TO omerta_app USING (true) WITH CHECK (true)';
    END IF;
  END IF;
END $$;
