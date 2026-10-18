-- Self-service Omerta bots: applications, room grants, commands, webhooks, encrypted keys.
-- Table names are unqualified so they follow search_path (the active schema today, omerta later).
-- Idempotent. Do not schema-qualify these names.
-- Boot still applies this file the same way as 20261017120000_chat_bots.sql.
-- If boot-time DDL moves to `npm run migrate`, include this file there and drop the matching readFileSync in server.js.

SELECT set_config('lock_timeout','3s',true);

ALTER TABLE chat_bots
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_glyph text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_url text,
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private',
  ADD COLUMN IF NOT EXISTS template_key text,
  ADD COLUMN IF NOT EXISTS template_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS ai_provider text,
  ADD COLUMN IF NOT EXISTS ai_base_url text,
  ADD COLUMN IF NOT EXISTS ai_model text,
  ADD COLUMN IF NOT EXISTS ai_system_prompt text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ai_temperature numeric(3,2) NOT NULL DEFAULT 0.70,
  ADD COLUMN IF NOT EXISTS ai_max_tokens integer NOT NULL DEFAULT 300,
  ADD COLUMN IF NOT EXISTS ai_daily_messages integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS ai_daily_spend_cents integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS allow_platform_keys boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_visibility_check' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_visibility_check CHECK (visibility IN ('public', 'private'));
  END IF;
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_avatar_glyph_check' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_avatar_glyph_check
      CHECK (avatar_glyph IN ('', 'skull', 'dice', 'eye', 'moon', 'key', 'card'));
  END IF;
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_description_length' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_description_length CHECK (char_length(description) <= 400);
  END IF;
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_template_key_check' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_template_key_check
      CHECK (template_key IS NULL OR template_key IN ('assistant', 'automod', 'welcome', 'polls', 'reminders', 'dice'));
  END IF;
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_ai_provider_check' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_ai_provider_check
      CHECK (ai_provider IS NULL OR ai_provider IN ('openai', 'anthropic', 'xai', 'deepseek', 'gemini', 'openrouter', 'compatible'));
  END IF;
  IF to_regclass('chat_bots') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bots_ai_bounds' AND conrelid = to_regclass('chat_bots')
  ) THEN
    ALTER TABLE chat_bots ADD CONSTRAINT chat_bots_ai_bounds
      CHECK (ai_temperature BETWEEN 0 AND 2 AND ai_max_tokens BETWEEN 1 AND 1000
        AND ai_daily_messages BETWEEN 0 AND 5000 AND ai_daily_spend_cents BETWEEN 0 AND 100000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS chat_bot_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE CHECK (code ~ '^omi_[A-Za-z0-9_-]{16,80}$'),
  permissions text[] NOT NULL CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['read_messages', 'send_messages', 'edit_own', 'delete_own', 'add_reactions', 'manage_messages', 'mention', 'use_commands']::text[]
  ),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0)
);
ALTER TABLE chat_bot_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_invites FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_installs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('general', 'trade', 'nsfw') OR channel ~ '^room_[a-f0-9]{32}$'),
  permissions text[] NOT NULL CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['read_messages', 'send_messages', 'edit_own', 'delete_own', 'add_reactions', 'manage_messages', 'mention', 'use_commands']::text[]
  ),
  approved_by text NOT NULL,
  nsfw_ok boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'kicked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  kicked_at timestamptz,
  kicked_by text
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_bot_installs_live ON chat_bot_installs (bot_id, channel) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS chat_bot_installs_channel ON chat_bot_installs (channel, status);
ALTER TABLE chat_bot_installs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_installs FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_commands (
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 120),
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, name)
);
ALTER TABLE chat_bot_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_commands FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_webhooks (
  bot_id uuid PRIMARY KEY REFERENCES chat_bots(id) ON DELETE CASCADE,
  url text NOT NULL CHECK (char_length(url) BETWEEN 12 AND 500),
  key_id text NOT NULL,
  iv text NOT NULL,
  tag text NOT NULL,
  ciphertext text NOT NULL,
  events text[] NOT NULL DEFAULT ARRAY['message_create']::text[] CHECK (
    cardinality(events) > 0
    AND events <@ ARRAY['message_create', 'command', 'member_join', 'reaction_add']::text[]
  ),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_bot_webhooks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_webhooks FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_secrets (
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('openai', 'anthropic', 'xai', 'deepseek', 'gemini', 'openrouter', 'compatible')),
  key_id text NOT NULL,
  iv text NOT NULL,
  tag text NOT NULL,
  ciphertext text NOT NULL,
  last4 text NOT NULL CHECK (last4 ~ '^[A-Za-z0-9_-]{4}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, provider)
);
ALTER TABLE chat_bot_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_secrets FROM PUBLIC, anon, authenticated, service_role;

-- Existing boots keep the first last4 check until it is replaced. Dash and underscore are token alphabet.
DO $$
BEGIN
  IF to_regclass('chat_bot_secrets') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chat_bot_secrets_last4_check'
      AND pg_get_constraintdef(oid) NOT LIKE '%\_%' ESCAPE '\'
  ) THEN
    ALTER TABLE chat_bot_secrets DROP CONSTRAINT chat_bot_secrets_last4_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_bot_secrets_last4_check'
  ) THEN
    ALTER TABLE chat_bot_secrets
      ADD CONSTRAINT chat_bot_secrets_last4_check CHECK (last4 ~ '^[A-Za-z0-9_-]{4}$');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS chat_bot_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bot_id uuid REFERENCES chat_bots(id) ON DELETE SET NULL,
  actor_account_id text,
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 40),
  channel text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_bot_audit_bot_time ON chat_bot_audit (bot_id, id DESC);
ALTER TABLE chat_bot_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_audit FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_hits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_bot_hits_recent ON chat_bot_hits (bot_id, channel, kind, created_at DESC);
ALTER TABLE chat_bot_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_hits FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_dm_allows (
  bot_account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  user_account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  allowed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_account_id, user_account_id),
  CHECK (bot_account_id <> user_account_id)
);
ALTER TABLE chat_bot_dm_allows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_dm_allows FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_welcomes (
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL,
  account_id text NOT NULL,
  welcomed_on date NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (bot_id, channel, account_id, welcomed_on)
);
ALTER TABLE chat_bot_welcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_welcomes FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_reminders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  due_at timestamptz NOT NULL,
  fired_at timestamptz
);
CREATE INDEX IF NOT EXISTS chat_bot_reminders_due ON chat_bot_reminders (due_at) WHERE fired_at IS NULL;
ALTER TABLE chat_bot_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_reminders FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_ai_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  cents integer NOT NULL DEFAULT 1 CHECK (cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_bot_ai_usage_day ON chat_bot_ai_usage (bot_id, created_at DESC);
ALTER TABLE chat_bot_ai_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_ai_usage FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS chat_bot_counters (
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL,
  kind text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0 CHECK (hits >= 0),
  PRIMARY KEY (bot_id, channel, kind, window_start)
);
ALTER TABLE chat_bot_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_counters FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS chat_bot_counters_window ON chat_bot_counters (window_start);

CREATE TABLE IF NOT EXISTS chat_bot_members (
  bot_id uuid NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
  channel text NOT NULL,
  account_id text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, channel, account_id)
);
ALTER TABLE chat_bot_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE chat_bot_members FROM PUBLIC, anon, authenticated, service_role;

-- Widen token scopes and room grants. Existing checks from earlier boots stay until replaced.
DO $$
DECLARE
  con record;
  rel regclass;
  tblname text;
BEGIN
  rel := to_regclass('chat_bot_tokens');
  IF rel IS NOT NULL THEN
    FOR con IN
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = rel AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%scopes%'
    LOOP
      IF con.def NOT ILIKE '%edit_own%' THEN
        EXECUTE format('ALTER TABLE chat_bot_tokens DROP CONSTRAINT %I', con.conname);
      END IF;
    END LOOP;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = rel AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%edit_own%'
    ) THEN
      ALTER TABLE chat_bot_tokens ADD CONSTRAINT chat_bot_tokens_scopes_check
        CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['inbox', 'send', 'edit_own', 'delete_own', 'manage_messages']::text[]);
    END IF;
  END IF;

  FOREACH tblname IN ARRAY ARRAY['chat_bot_invites', 'chat_bot_installs']
  LOOP
    IF to_regclass(tblname) IS NULL THEN CONTINUE; END IF;
    FOR con IN
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = to_regclass(tblname) AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%permissions%'
    LOOP
      IF con.def NOT ILIKE '%edit_own%' THEN
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', tblname, con.conname);
      END IF;
    END LOOP;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = to_regclass(tblname) AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%edit_own%'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK (cardinality(permissions) > 0 AND permissions <@ ARRAY[''read_messages'', ''send_messages'', ''edit_own'', ''delete_own'', ''add_reactions'', ''manage_messages'', ''mention'', ''use_commands'']::text[])',
        tblname,
        tblname || '_permissions_check'
      );
    END IF;
  END LOOP;
END $$;

-- Revoke API roles from every table in this migration and from any identity sequence it owns.
DO $$
DECLARE
  tbl text;
  seq text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'chat_bot_invites', 'chat_bot_installs', 'chat_bot_commands', 'chat_bot_webhooks',
    'chat_bot_secrets', 'chat_bot_audit', 'chat_bot_hits', 'chat_bot_dm_allows',
    'chat_bot_welcomes', 'chat_bot_reminders', 'chat_bot_ai_usage', 'chat_bot_counters',
    'chat_bot_members'
  ]
  LOOP
    IF to_regclass(tbl) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC, anon, authenticated, service_role', tbl);
    -- pg_get_serial_sequence errors (42703) when the column is absent. Seven of
    -- these tables have no id: commands, webhooks, secrets, dm_allows, welcomes, counters, members.
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass(tbl) AND attname = 'id' AND NOT attisdropped) THEN
      seq := pg_get_serial_sequence(tbl, 'id');
      IF seq IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated, service_role', seq);
      END IF;
    END IF;
  END LOOP;
END $$;

-- The limited omerta_app role, once it exists, can use these tables. No DDL grant.
-- RLS stays on for anon. The policy is only for omerta_app. The current owner bypasses RLS.
DO $$
DECLARE
  tbl text;
  seq text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'chat_bot_invites', 'chat_bot_installs', 'chat_bot_commands', 'chat_bot_webhooks',
      'chat_bot_secrets', 'chat_bot_audit', 'chat_bot_hits', 'chat_bot_dm_allows',
      'chat_bot_welcomes', 'chat_bot_reminders', 'chat_bot_ai_usage', 'chat_bot_counters',
      'chat_bot_members'
    ]
    LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO omerta_app', tbl);
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE policyname = tbl || '_app' AND tablename = tbl
      ) THEN
        EXECUTE format('CREATE POLICY %I ON %I TO omerta_app USING (true) WITH CHECK (true)', tbl || '_app', tbl);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass(tbl) AND attname = 'id' AND NOT attisdropped) THEN
        seq := pg_get_serial_sequence(tbl, 'id');
        IF seq IS NOT NULL THEN
          EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO omerta_app', seq);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;
