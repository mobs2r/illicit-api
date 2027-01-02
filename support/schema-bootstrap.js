'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

// Boot-time DDL extracted from server.js. Idempotent. Run only from
// `npm run migrate` with an owner role (MIGRATION_DATABASE_URL).
let pool = null;
let SESSION_TTL_DAYS = 1;
let WEBFISHING_TOKEN_TTL_DAYS_VALUE = 180;
let LOTTERY_TICKET_PRICE = 10;
let LOTTERY_BASE_JACKPOT = 500;
let ACCOUNT_ID_COLUMNS = [];
let accountIdSchemaRepairStatus = { attempted: false, failed: [] };

function sqlStringLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function loadAccountIdColumns() {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const start = source.indexOf('const ACCOUNT_ID_COLUMNS = [');
  const end = source.indexOf('\n];', start);
  if (start < 0 || end < 0) throw new Error('ACCOUNT_ID_COLUMNS is missing from server.js');
  const snippet = source.slice(start, end + 3).replace('const ACCOUNT_ID_COLUMNS', 'var ACCOUNT_ID_COLUMNS');
  return vm.runInNewContext(`${snippet}\nACCOUNT_ID_COLUMNS`);
}

const STARTUP_LOCK_TIMEOUT = '5s';
const STARTUP_STATEMENT_TIMEOUT = '60s';

// SQL files applied by direct query, in the former boot order. Migration
// filenames here are part of the ledger's run list.
const DIRECT_SQL_FILES = Object.freeze([
  'support/chat-moderation-schema.sql',
  'support/chat-safety-schema.sql',
  'supabase/migrations/20260919012139_crypto_donations.sql',
  'supabase/migrations/20260919133842_crypto_donation_quote_uniqueness.sql',
  'supabase/migrations/20260919134348_commerce_kernel.sql',
  'supabase/migrations/20260919140750_commerce_entitlement_revocations.sql',
  'supabase/migrations/20260921114500_chasterstrike_extension_sessions.sql',
  'supabase/migrations/20261006160000_webfishing_cloud_saves.sql',
  'support/chasterstrike/schema.sql',
  'support/chasterstrike/x-schema.sql',
  'support/chasterstrike/discord-schema.sql',
  'supabase/migrations/20261017120000_chat_bots.sql',
  'supabase/migrations/20261015194728_account_recovery_emails.sql',
  'supabase/migrations/20261015201455_codcity_identity_onboarding.sql',
  'supabase/migrations/20261008154000_codcity_hub.sql',
  'supabase/migrations/20261008170000_codcity_inventory.sql',
  'supabase/migrations/20261014210124_codcity_cosmetic_prestige.sql',
  'supabase/migrations/20261016122110_codcity_pills.sql',
  'supabase/migrations/20261009070000_codcity_match_awards.sql',
  'supabase/migrations/20261009120000_crypto_donation_chains.sql',
  'supabase/migrations/20261010170000_gknuckle_wishes.sql'
]);

// Tail migrations, timestamp order, each wrapped in BEGIN/COMMIT.
// 20261018050000 follows 20261009180423. 20261018051000 follows that.
const TAIL_MIGRATION_FILES = Object.freeze([
  '20260912020822_place_board.sql',
  '20260912024523_multiplayer_world.sql',
  '20260912050151_place_inspector_indexes.sql',
  '20260912133838_kick_emote_entitlements.sql',
  '20260912135601_timed_coin_boosters.sql',
  '20260913150957_chat_room_moderation.sql',
  '20260918144729_account_bans.sql',
  '20260919135130_commerce_ledger_function_search_path.sql',
  '20260920145250_place_canvas_maps.sql',
  '20260927171214_chat_user_safety.sql',
  '20261006150500_chat_admin_panel.sql',
  '20261009180423_gknuckle_bugz_wallet.sql',
  '20261018050000_peen_fortress.sql',
  '20261018051000_chasterstrike_classic_counterstrike.sql',
  '20261018052000_garrys_lock_rules.sql',
  '20261018140000_bot_developer.sql',
  '20261018153000_core_account_roles.sql',
  '20261018190000_codcity_match_progression.sql',
  '20261018200000_bot_admin_disable_and_ai_claims.sql',
  '20261018200500_core_active_illicit_id.sql',
  '20261019001015_support_desk.sql',
  '20261019001556_support_desk_least_privilege.sql',
  '20261027143000_locklink_desktop.sql'
]);

// On disk, and deliberately not applied. Mushrum Cloud and trust-checker are
// not deployed, and 20261018171000 creates a trust_desk login that needs a
// password first. Profile comments wait for owner approval and a fresh backup.
// The Pachinko drop ledger stays here until that same backup-and-approval
// step; deploy migrate must not create pachinko_drops.
// A migration moves out of HELD only with owner approval.
const HELD_MIGRATIONS = Object.freeze([
  '20261018160000_mushrum_cloud.sql',
  '20261101140000_profile_comments.sql',
  '20261018170000_trust_enable_reads.sql',
  '20261018171000_trust_cases.sql',
  '20261027130000_pachinko_drop_ledger.sql'
]);

function sqlFilesToRun() {
  return Object.freeze([
    'support/start-up.sql',
    ...DIRECT_SQL_FILES,
    ...TAIL_MIGRATION_FILES.map(name => `supabase/migrations/${name}`)
  ]);
}

function migrationFilesToRun() {
  return sqlFilesToRun()
    .filter(file => file.startsWith('supabase/migrations/'))
    .map(file => path.basename(file));
}

// start-up.sql opens its own transactions (BEGIN; ... COMMIT;). SET LOCAL has
// to follow each BEGIN or it does not apply to the deletes, updates, and
// DROP TABLE IF EXISTS in that block.
function startupSqlWithTimeouts(sql) {
  const settings = `SET LOCAL lock_timeout = '${STARTUP_LOCK_TIMEOUT}';\nSET LOCAL statement_timeout = '${STARTUP_STATEMENT_TIMEOUT}';`;
  if (!/^BEGIN;/m.test(sql)) return `BEGIN;\n${settings}\n${sql}\nCOMMIT;\n`;
  return sql.replace(/^BEGIN;/gm, `BEGIN;\n${settings}`);
}

async function applyBootDdl(target, options = {}) {
  pool = target;
  SESSION_TTL_DAYS = options.sessionTtlDays ?? SESSION_TTL_DAYS;
  WEBFISHING_TOKEN_TTL_DAYS_VALUE = options.webfishingTokenTtlDays ?? WEBFISHING_TOKEN_TTL_DAYS_VALUE;
  ACCOUNT_ID_COLUMNS = loadAccountIdColumns();
  const startupSql = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');
  await pool.query(startupSqlWithTimeouts(startupSql));
  await ensureSessionTable();
  await prepareAuthSchema();
  await applyArcadeEconomySchema();
  return { accountIdSchemaRepairStatus };
}


async function ensureSessionTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "session" (
      "sid"    varchar      NOT NULL COLLATE "default",
      "sess"   json         NOT NULL,
      "expire" timestamp(6) NOT NULL,
      CONSTRAINT "session_pkey" PRIMARY KEY ("sid")
    );
    CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
  `);
  console.log('Session table ready');
}

async function applyMigrationFiles(files, db = pool) {
  const held = new Set(HELD_MIGRATIONS);
  for (const file of files) {
    if (held.has(path.basename(file))) {
      throw new Error(`${file} is HELD and is not applied by migrate`);
    }
    const full = path.join(root, 'supabase/migrations', file);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing supabase/migrations/${file}`);
    }
    // One transaction so SET LOCAL lock_timeout in the psql -1 migrations actually applies.
    // BEGIN, the file and COMMIT must share one connection, so a pool lends a client first.
    const ownClient = typeof db.release !== 'function' && typeof db.connect === 'function';
    const client = ownClient ? await db.connect() : db;
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(full, 'utf8'));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      if (ownClient) client.release();
    }
  }
}

async function runOptionalAuthSchemaQuery(sql, label) {
  try {
    await pool.query(sql);
  } catch (err) {
    console.warn(`Optional auth schema step skipped (${label}): ${err.message}`);
  }
}

async function repairLegacySteamIdentities() {
  await pool.query(`
    INSERT INTO auth_identities (
      provider,
      provider_user_id,
      account_id,
      username,
      avatar,
      email,
      email_normalized,
      display_on_profile,
      linked_at,
      last_login_at
    )
    SELECT
      'steam',
      p.steam_id,
      p.steam_id,
      COALESCE(NULLIF(p.username, ''), 'Steam User'),
      p.avatar,
      p.email,
      p.email_normalized,
      true,
      COALESCE(p.created_at, now()),
      COALESCE(p.last_login_at, now())
    FROM players p
    WHERE p.steam_id ~ '^[0-9]{17}$'
      AND NOT EXISTS (
        SELECT 1
        FROM auth_identities ai
        WHERE ai.provider = 'steam'
          AND ai.provider_user_id = p.steam_id
      )
    ON CONFLICT (provider, provider_user_id) DO NOTHING;

    UPDATE auth_identities ai
    SET account_id = ai.provider_user_id,
        last_login_at = now()
    WHERE ai.provider = 'steam'
      AND ai.provider_user_id ~ '^[0-9]{17}$'
      AND NOT EXISTS (
        SELECT 1 FROM players p WHERE p.steam_id = ai.account_id
      )
      AND EXISTS (
        SELECT 1 FROM players p WHERE p.steam_id = ai.provider_user_id
      );
  `);
}

async function repairWebSessionSchema() {
  await pool.query(`
    DO $$
    DECLARE
      constraint_ref record;
      index_ref record;
    BEGIN
      FOR constraint_ref IN
        SELECT n.nspname AS schema_name, c.relname AS table_name, con.conname AS constraint_name
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = 'web_sessions'
          AND con.contype = 'u'
          AND (
            SELECT array_agg(a.attname::text ORDER BY a.attname::text)
            FROM unnest(con.conkey) AS k(attnum)
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
          ) = ARRAY['steam_id']
      LOOP
        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', constraint_ref.schema_name, constraint_ref.table_name, constraint_ref.constraint_name);
      END LOOP;

      FOR index_ref IN
        SELECT idx.indexrelid::regclass AS index_name
        FROM pg_index idx
        JOIN pg_class tbl ON tbl.oid = idx.indrelid
        JOIN pg_namespace n ON n.oid = tbl.relnamespace
        WHERE n.nspname = current_schema()
          AND tbl.relname = 'web_sessions'
          AND idx.indisunique
          AND NOT idx.indisprimary
          AND (
            SELECT array_agg(a.attname::text ORDER BY a.attname::text)
            FROM unnest(idx.indkey) AS k(attnum)
            JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
            WHERE k.attnum <> 0
          ) = ARRAY['steam_id']
      LOOP
        EXECUTE format('DROP INDEX IF EXISTS %s', index_ref.index_name);
      END LOOP;
    END $$;
  `);
}

async function widenAccountIdColumns() {
  const failed = [];
  for (const [tableName, columnName] of ACCOUNT_ID_COLUMNS) {
    const label = `${tableName}.${columnName}`;
    try {
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = ${sqlStringLiteral(tableName)}
              AND column_name = ${sqlStringLiteral(columnName)}
              AND data_type <> 'text'
          ) THEN
            EXECUTE 'ALTER TABLE ' || quote_ident(${sqlStringLiteral(tableName)}) ||
                    ' ALTER COLUMN ' || quote_ident(${sqlStringLiteral(columnName)}) ||
                    ' TYPE text USING ' || quote_ident(${sqlStringLiteral(columnName)}) || '::text';
          END IF;
        END $$;
      `);
    } catch (err) {
      failed.push(label);
      console.warn(`Account id column repair skipped (${label}): ${err.message}`);
    }
  }
  accountIdSchemaRepairStatus = { attempted: true, failed };
}

async function prepareAuthSchema() {
  await widenAccountIdColumns();
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS player_uid_seq;
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS uid bigint,
      ADD COLUMN IF NOT EXISTS b1_sync_status text,
      ADD COLUMN IF NOT EXISTS sar_level integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS sar_level_synced_at timestamptz,
      ADD COLUMN IF NOT EXISTS sar_level_sync_status text,
      ADD COLUMN IF NOT EXISTS sar_level_source text,
      ADD COLUMN IF NOT EXISTS pool_elo integer NOT NULL DEFAULT 1000,
      ADD COLUMN IF NOT EXISTS gknuckle_bugz integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS login_username text,
      ADD COLUMN IF NOT EXISTS login_username_normalized text,
      ADD COLUMN IF NOT EXISTS email text,
      ADD COLUMN IF NOT EXISTS email_normalized text,
      ADD COLUMN IF NOT EXISTS password_hash text,
      ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
      ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
      ADD COLUMN IF NOT EXISTS inactivity_tax_last_at timestamptz,
      ADD COLUMN IF NOT EXISTS inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS inactivity_tax_days integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS vanity_slug text,
      ADD COLUMN IF NOT EXISTS profile_bio text,
      ADD COLUMN IF NOT EXISTS profile_showcase_item text,
      ADD COLUMN IF NOT EXISTS chaotic_integrations jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS hide_from_leaderboard boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
      ADD COLUMN IF NOT EXISTS banned_at timestamptz,
      ADD COLUMN IF NOT EXISTS ban_reason text,
      ADD COLUMN IF NOT EXISTS banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS deletion_notice text,
      ADD COLUMN IF NOT EXISTS chaster_username text,
      ADD COLUMN IF NOT EXISTS chaster_profile_url text,
      ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS e621_username text,
      ADD COLUMN IF NOT EXISTS e621_user_id text,
      ADD COLUMN IF NOT EXISTS e621_profile_url text,
      ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS e621_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS lovense_username text,
      ADD COLUMN IF NOT EXISTS lovense_profile_url text,
      ADD COLUMN IF NOT EXISTS lovense_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS lovense_display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS pishock_username text,
      ADD COLUMN IF NOT EXISTS pishock_profile_url text,
      ADD COLUMN IF NOT EXISTS pishock_linked_at timestamptz,
      ADD COLUMN IF NOT EXISTS pishock_display_on_profile boolean NOT NULL DEFAULT true;
    DO $gknuckle$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'players_gknuckle_bugz_range'
          AND conrelid = 'players'::regclass
      ) THEN
        ALTER TABLE players ADD CONSTRAINT players_gknuckle_bugz_range
          CHECK (gknuckle_bugz BETWEEN 0 AND 999);
      END IF;
    END
    $gknuckle$;
    CREATE TABLE IF NOT EXISTS gknuckle_bugz_events (
      event_id text PRIMARY KEY CHECK (char_length(event_id) BETWEEN 8 AND 160),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      steam_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('cash_in', 'save', 'mill')),
      amount integer NOT NULL DEFAULT 0,
      bugz_before integer NOT NULL CHECK (bugz_before BETWEEN 0 AND 999),
      bugz_after integer NOT NULL CHECK (bugz_after BETWEEN 0 AND 999),
      coins_awarded numeric(20,3) NOT NULL DEFAULT 0,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_gknuckle_bugz_events_account_created
      ON gknuckle_bugz_events(account_id, created_at DESC);
    ALTER TABLE gknuckle_bugz_events ENABLE ROW LEVEL SECURITY;
    WITH numbered AS (
      SELECT steam_id, ROW_NUMBER() OVER (ORDER BY created_at ASC NULLS LAST, steam_id ASC) AS next_uid
      FROM players
      WHERE uid IS NULL
    )
    UPDATE players p
    SET uid = numbered.next_uid
    FROM numbered
    WHERE p.steam_id = numbered.steam_id;
    SELECT setval('player_uid_seq', GREATEST(COALESCE((SELECT MAX(uid) FROM players), 0) + 1, 1), false);
    ALTER TABLE players
      ALTER COLUMN uid SET DEFAULT nextval('player_uid_seq');
    CREATE TABLE IF NOT EXISTS b1_inventory_cache (
      steam_inventory_id text PRIMARY KEY,
      account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      b1_count integer NOT NULL DEFAULT 0,
      emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
      synced_at timestamptz,
      sync_status text NOT NULL DEFAULT 'pending',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS player_emotes (
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      emote_name text NOT NULL,
      count integer NOT NULL DEFAULT 0,
      icon_url text,
      market_hash_name text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (steam_id, emote_name)
    );
    ALTER TABLE player_emotes
      ADD COLUMN IF NOT EXISTS icon_url text,
      ADD COLUMN IF NOT EXISTS market_hash_name text,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS chat_messages (
      id bigserial PRIMARY KEY,
      steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      channel text NOT NULL DEFAULT 'general',
      recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      message_kind text NOT NULL DEFAULT 'message',
      body text NOT NULL,
      emotes jsonb NOT NULL DEFAULT '[]'::jsonb,
      gif_url text,
      link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
      moderation_status text NOT NULL DEFAULT 'visible',
      moderation_reason text,
      moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      moderated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      edited_at timestamptz,
      deleted_at timestamptz
    );
    ALTER TABLE chat_messages
      ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'general',
      ADD COLUMN IF NOT EXISTS recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'message',
      ADD COLUMN IF NOT EXISTS gif_url text,
      ADD COLUMN IF NOT EXISTS link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
      ADD COLUMN IF NOT EXISTS moderation_reason text,
      ADD COLUMN IF NOT EXISTS moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
      ADD COLUMN IF NOT EXISTS edited_at timestamptz,
      ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    CREATE TABLE IF NOT EXISTS chat_dm_threads (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      contact_account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      opened_at timestamptz NOT NULL DEFAULT now(),
      last_opened_at timestamptz,
      last_message_at timestamptz,
      PRIMARY KEY (account_id, contact_account_id),
      CHECK (account_id <> contact_account_id)
    );
    CREATE TABLE IF NOT EXISTS chat_reactions (
      message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      emote_name text NOT NULL,
      emote_code text NOT NULL,
      icon_url text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (message_id, steam_id, emote_name)
    );
    CREATE TABLE IF NOT EXISTS chat_moderators (
      steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      granted_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      can_moderate boolean NOT NULL DEFAULT true,
      can_ban boolean NOT NULL DEFAULT true,
      granted_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_bans (
      steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
      reason text,
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_blocked_terms (
      term text PRIMARY KEY,
      category text NOT NULL DEFAULT 'abuse',
      enabled boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS auth_identities (
      provider text NOT NULL,
      provider_user_id text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      username text,
      avatar text,
      email text,
      email_normalized text,
      display_on_profile boolean NOT NULL DEFAULT true,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      linked_at timestamptz NOT NULL DEFAULT now(),
      last_login_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, provider_user_id)
    );
    ALTER TABLE auth_identities
      ADD COLUMN IF NOT EXISTS email_normalized text,
      ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now();
    UPDATE auth_identities SET display_on_profile = false WHERE provider = 'google' AND display_on_profile = true;
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS phone_e164 text,
      ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
      ADD COLUMN IF NOT EXISTS totp_secret_cipher text,
      ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz,
      ADD COLUMN IF NOT EXISTS totp_last_counter bigint;
    CREATE TABLE IF NOT EXISTS account_recovery_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      code_cipher text,
      created_at timestamptz NOT NULL DEFAULT now(),
      used_at timestamptz
    );
    ALTER TABLE account_recovery_codes
      ADD COLUMN IF NOT EXISTS code_cipher text;
    CREATE TABLE IF NOT EXISTS account_recovery_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      method text NOT NULL CHECK (method IN ('email', 'sms', 'phone_verify')),
      secret_hash text NOT NULL,
      delivery_target text,
      expires_at timestamptz NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      used_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS auth_totp_setups (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      secret_cipher text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_two_factor_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider text NOT NULL,
      challenge_hash text NOT NULL UNIQUE,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS age_verifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider text NOT NULL,
      provider_session_hash text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      age_threshold smallint NOT NULL DEFAULT 18,
      assurance_method text,
      verified_at timestamptz,
      expires_at timestamptz,
      last_event_id text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (provider, provider_session_hash),
      CHECK (status IN ('pending', 'approved', 'declined', 'review', 'expired', 'abandoned'))
    );
    CREATE INDEX IF NOT EXISTS age_verifications_account_status_idx
      ON age_verifications(account_id, status, expires_at DESC);
    -- Age assurance is backend-only. The Data API must not expose provider
    -- references or manual-attestation audit metadata to browser roles.
    ALTER TABLE age_verifications ENABLE ROW LEVEL SECURITY;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON TABLE age_verifications FROM anon';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON TABLE age_verifications FROM authenticated';
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS auth_two_factor_challenges_account_idx
      ON auth_two_factor_challenges(account_id, created_at DESC);
    INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
    SELECT DISTINCT ON (COALESCE(ai.provider_user_id, p.steam_id))
           COALESCE(ai.provider_user_id, p.steam_id) AS steam_inventory_id,
           p.steam_id AS account_id,
           COALESCE(p.b1_count, 0) AS b1_count,
           p.b1_last_synced AS synced_at,
           COALESCE(p.b1_sync_status, CASE WHEN p.b1_last_synced IS NULL THEN 'pending' ELSE 'cached' END) AS sync_status,
           now() AS updated_at
    FROM players p
    LEFT JOIN auth_identities ai
      ON ai.account_id = p.steam_id
     AND ai.provider = 'steam'
    WHERE COALESCE(ai.provider_user_id, p.steam_id) IS NOT NULL
    ORDER BY COALESCE(ai.provider_user_id, p.steam_id), p.b1_last_synced DESC NULLS LAST
    ON CONFLICT (steam_inventory_id) DO UPDATE
    SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
        b1_count = GREATEST(EXCLUDED.b1_count, b1_inventory_cache.b1_count),
        synced_at = COALESCE(EXCLUDED.synced_at, b1_inventory_cache.synced_at),
        sync_status = COALESCE(EXCLUDED.sync_status, b1_inventory_cache.sync_status),
        updated_at = now();
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      access_token_cipher text,
      refresh_token_cipher text,
      expires_at timestamptz,
      scopes text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, account_id)
    );
    CREATE TABLE IF NOT EXISTS external_api_connections (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider text NOT NULL,
      username text,
      base_url text,
      credential_cipher text,
      settings jsonb NOT NULL DEFAULT '{}'::jsonb,
      display_on_profile boolean NOT NULL DEFAULT true,
      sync_status text NOT NULL DEFAULT 'saved',
      last_verified_at timestamptz,
      last_sync_error text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, provider)
    );
    CREATE INDEX IF NOT EXISTS external_api_connections_provider_idx
      ON external_api_connections(provider, updated_at DESC);
    CREATE TABLE IF NOT EXISTS user_presence (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      game_provider text,
      game_id text,
      game_name text,
      game_url text,
      game_icon_url text,
      game_started_at timestamptz,
      game_earnings_enabled boolean NOT NULL DEFAULT false,
      game_updated_at timestamptz,
      music_provider text,
      music_media_id text,
      music_title text,
      music_artist text,
      music_album text,
      music_artwork_url text,
      music_external_url text,
      music_embed_url text,
      music_duration_ms integer,
      music_position_ms integer,
      music_is_playing boolean NOT NULL DEFAULT false,
      radio_station_uuid text,
      radio_station_name text,
      radio_stream_url text,
      radio_homepage_url text,
      radio_favicon_url text,
      music_updated_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE user_presence
      ADD COLUMN IF NOT EXISTS game_icon_url text,
      ADD COLUMN IF NOT EXISTS game_started_at timestamptz,
      ADD COLUMN IF NOT EXISTS game_earnings_enabled boolean NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS user_presence_game_updated_idx ON user_presence(game_updated_at DESC);
    CREATE INDEX IF NOT EXISTS user_presence_music_updated_idx ON user_presence(music_updated_at DESC);
    CREATE TABLE IF NOT EXISTS locked_launch_configs (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      game_id text NOT NULL,
      steam_app_id text NOT NULL,
      chaster_lock_id text,
      chaster_required boolean NOT NULL DEFAULT true,
      cs2_share_code_cipher text,
      pishock_zeus_enabled boolean NOT NULL DEFAULT false,
      lovense_enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, game_id)
    );
    ALTER TABLE locked_launch_configs
      ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;
    UPDATE locked_launch_configs
      SET chaster_required = false
      WHERE chaster_lock_id IS NULL AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
    CREATE TABLE IF NOT EXISTS locked_launch_sessions (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      game_id text NOT NULL,
      steam_app_id text NOT NULL,
      status text NOT NULL DEFAULT 'created',
      chaster_lock_id text,
      started_at timestamptz NOT NULL DEFAULT now(),
      ended_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE locked_launch_sessions
      ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
      ADD COLUMN IF NOT EXISTS ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_ends_at timestamptz,
      ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
      ADD COLUMN IF NOT EXISTS remote_status text,
      ADD COLUMN IF NOT EXISTS sync_state text NOT NULL DEFAULT 'local',
      ADD COLUMN IF NOT EXISTS last_sync_error text,
      ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS bridge_token_hash text,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    UPDATE locked_launch_sessions
      SET chaster_required = false
      WHERE chaster_lock_id IS NULL AND created_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
    CREATE TABLE IF NOT EXISTS locked_launch_events (
      id bigserial PRIMARY KEY,
      session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
      event_type text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chasterstrike_demo_logs (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      source_type text NOT NULL CHECK (source_type IN ('upload', 'share_code')),
      file_name text,
      demo_sha256 text NOT NULL,
      player_query text NOT NULL,
      player_steam_id text NOT NULL,
      player_name text NOT NULL,
      map_name text,
      preset text NOT NULL CHECK (preset IN ('merciful', 'balanced', 'strict')),
      stats jsonb NOT NULL DEFAULT '{}'::jsonb,
      planned_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
      chaster_lock_id text,
      action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'processing', 'applied', 'partial', 'failed', 'skipped')),
      applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
      action_error text,
      analyzed_at timestamptz NOT NULL DEFAULT now(),
      applied_at timestamptz,
      UNIQUE (account_id, demo_sha256, player_steam_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_demo_logs_account_time
      ON chasterstrike_demo_logs(account_id, analyzed_at DESC);
    CREATE TABLE IF NOT EXISTS chasterstrike_share_codes (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      steam_id text NOT NULL,
      share_code_hash text NOT NULL,
      share_code_cipher text NOT NULL,
      share_code_hint text NOT NULL,
      source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'steam_history')),
      status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'analyzed', 'expired', 'failed')),
      analysis_id text REFERENCES chasterstrike_demo_logs(id) ON DELETE SET NULL,
      discovered_at timestamptz NOT NULL DEFAULT now(),
      analyzed_at timestamptz,
      last_attempt_at timestamptz,
      last_error text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (account_id, share_code_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_share_codes_account_status
      ON chasterstrike_share_codes(account_id, status, discovered_at DESC);
    CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      steam_id text NOT NULL,
      game_auth_code_cipher text NOT NULL,
      current_share_code_cipher text NOT NULL,
      current_share_code_hash text NOT NULL,
      current_share_code_hint text NOT NULL,
      connection_status text NOT NULL DEFAULT 'ready' CHECK (connection_status IN ('ready', 'needs_attention', 'rate_limited')),
      last_sync_at timestamptz,
      next_sync_at timestamptz,
      last_error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles (
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      lock_id text NOT NULL,
      connected_role text NOT NULL DEFAULT 'wearer' CHECK (connected_role IN ('wearer', 'keyholder', 'visitor')),
      lock_title text,
      lock_status text,
      wearer_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
      keyholder_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
      synced_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, lock_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chasterstrike_lock_profiles_account_sync
      ON chasterstrike_lock_profiles(account_id, synced_at DESC);
    CREATE TABLE IF NOT EXISTS web_sessions (
      token text PRIMARY KEY,
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
      last_seen_at timestamptz,
      user_agent text,
      ip_address text,
      browser_name text,
      device_name text
    );
    ALTER TABLE web_sessions
      ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS user_agent text,
      ADD COLUMN IF NOT EXISTS ip_address text,
      ADD COLUMN IF NOT EXISTS browser_name text,
      ADD COLUMN IF NOT EXISTS device_name text;
    ALTER TABLE web_sessions
      ALTER COLUMN expires_at SET DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days');
    CREATE TABLE IF NOT EXISTS integration_access_tokens (
      id text PRIMARY KEY,
      provider text NOT NULL,
      provider_user_id text NOT NULL,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      device_id text,
      display_name text,
      scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz,
      token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
      revoked_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE integration_access_tokens
      ADD COLUMN IF NOT EXISTS provider_user_id text,
      ADD COLUMN IF NOT EXISTS device_id text,
      ADD COLUMN IF NOT EXISTS display_name text,
      ADD COLUMN IF NOT EXISTS scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
      ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    DROP TABLE IF EXISTS integration_save_mirrors;
    CREATE TABLE IF NOT EXISTS webfishing_profiles (
      account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
      provider_user_id text NOT NULL,
      profile_slot text NOT NULL DEFAULT 'cloud',
      status text NOT NULL DEFAULT 'illicit_profile',
      avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
      server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      tutorial_skipped boolean NOT NULL DEFAULT true,
      local_save_deleted_at timestamptz,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_synced_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE webfishing_profiles
      ADD COLUMN IF NOT EXISTS provider_user_id text,
      ADD COLUMN IF NOT EXISTS profile_slot text NOT NULL DEFAULT 'cloud',
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'illicit_profile',
      ADD COLUMN IF NOT EXISTS avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS tutorial_skipped boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS local_save_deleted_at timestamptz,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS last_synced_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE webfishing_profiles ALTER COLUMN profile_slot SET DEFAULT 'cloud';
    UPDATE webfishing_profiles SET profile_slot = 'cloud' WHERE profile_slot IN ('slot_0', 'slot_4') AND status = 'illicit_profile';
    CREATE TABLE IF NOT EXISTS webfishing_item_definitions (
      item_id text PRIMARY KEY,
      name text NOT NULL,
      category text NOT NULL DEFAULT 'cosmetic',
      rarity text NOT NULL DEFAULT 'Common',
      tradable boolean NOT NULL DEFAULT true,
      marketable boolean NOT NULL DEFAULT true,
      repairable boolean NOT NULL DEFAULT true,
      properties jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE webfishing_item_definitions
      ADD COLUMN IF NOT EXISTS name text,
      ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'cosmetic',
      ADD COLUMN IF NOT EXISTS rarity text NOT NULL DEFAULT 'Common',
      ADD COLUMN IF NOT EXISTS tradable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS marketable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS repairable boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS webfishing_season_stats (
      season_id text NOT NULL DEFAULT 'season-0',
      steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      fish_caught bigint NOT NULL DEFAULT 0,
      fish_sold bigint NOT NULL DEFAULT 0,
      total_sales numeric(20,3) NOT NULL DEFAULT 0,
      shop_purchases bigint NOT NULL DEFAULT 0,
      shop_spent numeric(20,3) NOT NULL DEFAULT 0,
      quests_completed bigint NOT NULL DEFAULT 0,
      species_discovered integer NOT NULL DEFAULT 0,
      titles_unlocked integer NOT NULL DEFAULT 0,
      cosmetics_owned integer NOT NULL DEFAULT 0,
      compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
      completed boolean NOT NULL DEFAULT false,
      last_seen_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (season_id, steam_id)
    );
    ALTER TABLE webfishing_season_stats
      ADD COLUMN IF NOT EXISTS fish_caught bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS fish_sold bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_sales numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS shop_purchases bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS shop_spent numeric(20,3) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS quests_completed bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS species_discovered integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS titles_unlocked integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS cosmetics_owned integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS webfishing_game_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_id text NOT NULL REFERENCES integration_access_tokens(id) ON DELETE CASCADE,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      provider_user_id text NOT NULL,
      device_id text,
      instance_origin text NOT NULL,
      instance_key text NOT NULL,
      mod_version text,
      game_build text,
      status text NOT NULL DEFAULT 'active',
      event_sequence bigint NOT NULL DEFAULT 0,
      event_nonce_hash text NOT NULL,
      lobby_id text,
      lobby_owner_steam_id text,
      lobby_open boolean NOT NULL DEFAULT false,
      risk_score integer NOT NULL DEFAULT 0,
      risk_reason text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      started_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      ended_at timestamptz
    );
    ALTER TABLE webfishing_game_sessions
      ADD COLUMN IF NOT EXISTS instance_origin text,
      ADD COLUMN IF NOT EXISTS instance_key text,
      ADD COLUMN IF NOT EXISTS mod_version text,
      ADD COLUMN IF NOT EXISTS game_build text,
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
      ADD COLUMN IF NOT EXISTS event_sequence bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS event_nonce_hash text,
      ADD COLUMN IF NOT EXISTS lobby_id text,
      ADD COLUMN IF NOT EXISTS lobby_owner_steam_id text,
      ADD COLUMN IF NOT EXISTS lobby_open boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS risk_reason text,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS ended_at timestamptz;
    CREATE TABLE IF NOT EXISTS webfishing_economy_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      client_event_id uuid NOT NULL UNIQUE,
      session_id uuid NOT NULL REFERENCES webfishing_game_sessions(id) ON DELETE CASCADE,
      account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
      sequence bigint NOT NULL,
      event_type text NOT NULL,
      native_item_id text,
      item_id text,
      local_ref text,
      inventory_instance_id uuid,
      quantity integer NOT NULL DEFAULT 1,
      declared_amount numeric(20,3) NOT NULL DEFAULT 0,
      approved_amount numeric(20,3) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'pending',
      reason text,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      consumed_at timestamptz,
      UNIQUE (session_id, sequence)
    );
    ALTER TABLE webfishing_economy_events
      ADD COLUMN IF NOT EXISTS local_ref text,
      ADD COLUMN IF NOT EXISTS inventory_instance_id uuid,
      ADD COLUMN IF NOT EXISTS consumed_at timestamptz;
    CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_account_active
      ON webfishing_game_sessions(account_id, status, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_instance_lobby
      ON webfishing_game_sessions(instance_key, lobby_open, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_webfishing_events_account_created
      ON webfishing_economy_events(account_id, created_at DESC);
    UPDATE players SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
    UPDATE auth_identities SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
    UPDATE web_sessions SET expires_at = created_at + INTERVAL '${SESSION_TTL_DAYS} days' WHERE expires_at IS NULL;
  `);
  await repairWebSessionSchema();
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id ON web_sessions(steam_id)',
    'web session account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized ON players(login_username_normalized) WHERE login_username_normalized IS NOT NULL',
    'login username uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_email_normalized ON players(email_normalized) WHERE email_normalized IS NOT NULL',
    'player email lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_uid ON players(uid) WHERE uid IS NOT NULL',
    'player uid uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_players_vanity_slug ON players(vanity_slug) WHERE vanity_slug IS NOT NULL',
    'player vanity uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_uid_public ON players(uid) WHERE hide_from_leaderboard = false',
    'player uid public ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_players_uid_active_public ON players(uid) WHERE hide_from_leaderboard = false AND deleted_at IS NULL',
    'player active uid public ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_b1_inventory_cache_synced ON b1_inventory_cache(synced_at NULLS FIRST)',
    'b1 cache sync ordering'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id ON auth_identities(account_id)',
    'identity account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized ON auth_identities(email_normalized) WHERE email_normalized IS NOT NULL',
    'identity email lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_recovery_codes_account_unused ON account_recovery_codes(account_id, created_at DESC) WHERE used_at IS NULL',
    'recovery code lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_recovery_challenges_account_method ON account_recovery_challenges(account_id, method, created_at DESC)',
    'recovery challenge lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_players_phone_verified_unique ON players(phone_e164) WHERE phone_e164 IS NOT NULL AND phone_verified_at IS NOT NULL',
    'verified phone uniqueness'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id ON oauth_tokens(account_id)',
    'oauth token account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id ON locked_launch_sessions(account_id, created_at DESC)',
    'locked launch session lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_account ON integration_access_tokens(account_id, provider, last_seen_at DESC)',
    'integration token account lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_provider_user ON integration_access_tokens(provider, provider_user_id, created_at DESC)',
    'integration token provider lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_profiles_provider_user ON webfishing_profiles(provider_user_id, last_synced_at DESC)',
    'WEBFISHING profile lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_item_definitions_category ON webfishing_item_definitions(category, rarity, item_id)',
    'WEBFISHING item definition lookup'
  );
  await runOptionalAuthSchemaQuery(
    'CREATE INDEX IF NOT EXISTS idx_webfishing_season_stats_seen ON webfishing_season_stats(last_seen_at DESC)',
    'WEBFISHING season presence lookup'
  );
  await repairLegacySteamIdentities();
  // Former boot files, then the tail. HELD_MIGRATIONS are not in either list.
  // SQL file bytes are omerta's. Do not rewrite an applied migration to drop public.
  for (const file of DIRECT_SQL_FILES) {
    await pool.query(fs.readFileSync(path.join(root, file), 'utf8'));
  }
  await applyMigrationFiles(TAIL_MIGRATION_FILES);
}

async function applyArcadeEconomySchema() {
    await pool.query(`
      CREATE SEQUENCE IF NOT EXISTS player_uid_seq;
      ALTER TABLE players
        ADD COLUMN IF NOT EXISTS uid bigint,
        ADD COLUMN IF NOT EXISTS b1_sync_status text,
        ADD COLUMN IF NOT EXISTS sar_level integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS sar_level_synced_at timestamptz,
        ADD COLUMN IF NOT EXISTS sar_level_sync_status text,
        ADD COLUMN IF NOT EXISTS sar_level_source text,
        ADD COLUMN IF NOT EXISTS pool_elo integer NOT NULL DEFAULT 1000,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS login_username text,
        ADD COLUMN IF NOT EXISTS login_username_normalized text,
        ADD COLUMN IF NOT EXISTS email text,
        ADD COLUMN IF NOT EXISTS email_normalized text,
        ADD COLUMN IF NOT EXISTS password_hash text,
        ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
        ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
        ADD COLUMN IF NOT EXISTS inactivity_tax_last_at timestamptz,
        ADD COLUMN IF NOT EXISTS inactivity_tax_total numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS inactivity_tax_days integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS vanity_slug text,
        ADD COLUMN IF NOT EXISTS profile_bio text,
        ADD COLUMN IF NOT EXISTS profile_showcase_item text,
        ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
        ADD COLUMN IF NOT EXISTS banned_at timestamptz,
        ADD COLUMN IF NOT EXISTS ban_reason text,
        ADD COLUMN IF NOT EXISTS banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS deletion_notice text,
        ADD COLUMN IF NOT EXISTS chaster_username text,
        ADD COLUMN IF NOT EXISTS chaster_profile_url text,
        ADD COLUMN IF NOT EXISTS chaster_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS e621_username text,
        ADD COLUMN IF NOT EXISTS e621_user_id text,
        ADD COLUMN IF NOT EXISTS e621_profile_url text,
        ADD COLUMN IF NOT EXISTS e621_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS e621_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS lovense_username text,
        ADD COLUMN IF NOT EXISTS lovense_profile_url text,
        ADD COLUMN IF NOT EXISTS lovense_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS lovense_display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS pishock_username text,
        ADD COLUMN IF NOT EXISTS pishock_profile_url text,
        ADD COLUMN IF NOT EXISTS pishock_linked_at timestamptz,
        ADD COLUMN IF NOT EXISTS pishock_display_on_profile boolean NOT NULL DEFAULT true;
      WITH numbered AS (
        SELECT steam_id, ROW_NUMBER() OVER (ORDER BY created_at ASC NULLS LAST, steam_id ASC) AS next_uid
        FROM players
        WHERE uid IS NULL
      )
      UPDATE players p
      SET uid = numbered.next_uid
      FROM numbered
      WHERE p.steam_id = numbered.steam_id;
      SELECT setval('player_uid_seq', GREATEST(COALESCE((SELECT MAX(uid) FROM players), 0) + 1, 1), false);
      ALTER TABLE players
        ALTER COLUMN uid SET DEFAULT nextval('player_uid_seq');
      CREATE TABLE IF NOT EXISTS b1_inventory_cache (
        steam_inventory_id text PRIMARY KEY,
        account_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        b1_count integer NOT NULL DEFAULT 0,
        emotes jsonb NOT NULL DEFAULT '{}'::jsonb,
        synced_at timestamptz,
        sync_status text NOT NULL DEFAULT 'pending',
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS player_emotes (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        emote_name text NOT NULL,
        count integer NOT NULL DEFAULT 0,
        icon_url text,
        market_hash_name text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, emote_name)
      );
      ALTER TABLE player_emotes
        ADD COLUMN IF NOT EXISTS icon_url text,
        ADD COLUMN IF NOT EXISTS market_hash_name text,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS chat_messages (
        id bigserial PRIMARY KEY,
        steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        channel text NOT NULL DEFAULT 'general',
        recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        message_kind text NOT NULL DEFAULT 'message',
        body text NOT NULL,
        emotes jsonb NOT NULL DEFAULT '[]'::jsonb,
        gif_url text,
        link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
        moderation_status text NOT NULL DEFAULT 'visible',
        moderation_reason text,
        moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        moderated_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        edited_at timestamptz,
        deleted_at timestamptz
      );
      ALTER TABLE chat_messages
        ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'general',
        ADD COLUMN IF NOT EXISTS recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'message',
        ADD COLUMN IF NOT EXISTS gif_url text,
        ADD COLUMN IF NOT EXISTS link_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'visible',
        ADD COLUMN IF NOT EXISTS moderation_reason text,
        ADD COLUMN IF NOT EXISTS moderated_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
        ADD COLUMN IF NOT EXISTS edited_at timestamptz,
        ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
      CREATE TABLE IF NOT EXISTS chat_dm_threads (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        contact_account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        opened_at timestamptz NOT NULL DEFAULT now(),
        last_opened_at timestamptz,
        last_message_at timestamptz,
        PRIMARY KEY (account_id, contact_account_id),
        CHECK (account_id <> contact_account_id)
      );
      CREATE TABLE IF NOT EXISTS chat_reactions (
        message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        emote_name text NOT NULL,
        emote_code text NOT NULL,
        icon_url text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (message_id, steam_id, emote_name)
      );
      CREATE TABLE IF NOT EXISTS chat_moderators (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        granted_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        can_moderate boolean NOT NULL DEFAULT true,
        can_ban boolean NOT NULL DEFAULT true,
        granted_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chat_bans (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        banned_by text REFERENCES players(steam_id) ON DELETE SET NULL,
        reason text,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chat_blocked_terms (
        term text PRIMARY KEY,
        category text NOT NULL DEFAULT 'abuse',
        enabled boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS auth_identities (
        provider text NOT NULL,
        provider_user_id text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        username text,
        avatar text,
        email text,
        email_normalized text,
        display_on_profile boolean NOT NULL DEFAULT true,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        linked_at timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, provider_user_id)
      );
      ALTER TABLE auth_identities
        ADD COLUMN IF NOT EXISTS email_normalized text,
        ADD COLUMN IF NOT EXISTS display_on_profile boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS linked_at timestamptz NOT NULL DEFAULT now();
      UPDATE auth_identities SET display_on_profile = false WHERE provider = 'google' AND display_on_profile = true;
      INSERT INTO b1_inventory_cache (steam_inventory_id, account_id, b1_count, synced_at, sync_status, updated_at)
      SELECT DISTINCT ON (COALESCE(ai.provider_user_id, p.steam_id))
             COALESCE(ai.provider_user_id, p.steam_id) AS steam_inventory_id,
             p.steam_id AS account_id,
             COALESCE(p.b1_count, 0) AS b1_count,
             p.b1_last_synced AS synced_at,
             COALESCE(p.b1_sync_status, CASE WHEN p.b1_last_synced IS NULL THEN 'pending' ELSE 'cached' END) AS sync_status,
             now() AS updated_at
      FROM players p
      LEFT JOIN auth_identities ai
        ON ai.account_id = p.steam_id
       AND ai.provider = 'steam'
      WHERE COALESCE(ai.provider_user_id, p.steam_id) IS NOT NULL
      ORDER BY COALESCE(ai.provider_user_id, p.steam_id), p.b1_last_synced DESC NULLS LAST
      ON CONFLICT (steam_inventory_id) DO UPDATE
      SET account_id = COALESCE(EXCLUDED.account_id, b1_inventory_cache.account_id),
          b1_count = GREATEST(EXCLUDED.b1_count, b1_inventory_cache.b1_count),
          synced_at = COALESCE(EXCLUDED.synced_at, b1_inventory_cache.synced_at),
          sync_status = COALESCE(EXCLUDED.sync_status, b1_inventory_cache.sync_status),
          updated_at = now();
      CREATE TABLE IF NOT EXISTS oauth_tokens (
        provider text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        access_token_cipher text,
        refresh_token_cipher text,
        expires_at timestamptz,
        scopes text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, account_id)
      );
      CREATE TABLE IF NOT EXISTS external_api_connections (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        provider text NOT NULL,
        username text,
        base_url text,
        credential_cipher text,
        settings jsonb NOT NULL DEFAULT '{}'::jsonb,
        display_on_profile boolean NOT NULL DEFAULT true,
        sync_status text NOT NULL DEFAULT 'saved',
        last_verified_at timestamptz,
        last_sync_error text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, provider)
      );
      CREATE INDEX IF NOT EXISTS external_api_connections_provider_idx
        ON external_api_connections(provider, updated_at DESC);
      CREATE TABLE IF NOT EXISTS user_presence (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        game_provider text,
        game_id text,
        game_name text,
        game_url text,
        game_icon_url text,
        game_started_at timestamptz,
        game_earnings_enabled boolean NOT NULL DEFAULT false,
        game_updated_at timestamptz,
        music_provider text,
        music_media_id text,
        music_title text,
        music_artist text,
        music_album text,
        music_artwork_url text,
        music_external_url text,
        music_embed_url text,
        music_duration_ms integer,
        music_position_ms integer,
        music_is_playing boolean NOT NULL DEFAULT false,
        radio_station_uuid text,
        radio_station_name text,
        radio_stream_url text,
        radio_homepage_url text,
        radio_favicon_url text,
        music_updated_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_presence
        ADD COLUMN IF NOT EXISTS game_icon_url text,
        ADD COLUMN IF NOT EXISTS game_started_at timestamptz,
        ADD COLUMN IF NOT EXISTS game_earnings_enabled boolean NOT NULL DEFAULT false;
      CREATE INDEX IF NOT EXISTS user_presence_game_updated_idx ON user_presence(game_updated_at DESC);
      CREATE INDEX IF NOT EXISTS user_presence_music_updated_idx ON user_presence(music_updated_at DESC);
      CREATE TABLE IF NOT EXISTS locked_launch_configs (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        game_id text NOT NULL,
        steam_app_id text NOT NULL,
        chaster_lock_id text,
        chaster_required boolean NOT NULL DEFAULT true,
        cs2_share_code_cipher text,
        pishock_zeus_enabled boolean NOT NULL DEFAULT false,
        lovense_enabled boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, game_id)
      );
      ALTER TABLE locked_launch_configs
        ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true;
      UPDATE locked_launch_configs
        SET chaster_required = false
        WHERE chaster_lock_id IS NULL AND updated_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
      CREATE TABLE IF NOT EXISTS locked_launch_sessions (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        game_id text NOT NULL,
        steam_app_id text NOT NULL,
        status text NOT NULL DEFAULT 'created',
        chaster_lock_id text,
        started_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE locked_launch_sessions
        ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 1800,
        ADD COLUMN IF NOT EXISTS ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_ends_at timestamptz,
        ADD COLUMN IF NOT EXISTS chaster_required boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
        ADD COLUMN IF NOT EXISTS remote_status text,
        ADD COLUMN IF NOT EXISTS sync_state text NOT NULL DEFAULT 'local',
        ADD COLUMN IF NOT EXISTS last_sync_error text,
        ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS bridge_token_hash text,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
      UPDATE locked_launch_sessions
        SET chaster_required = false
        WHERE chaster_lock_id IS NULL AND created_at < TIMESTAMPTZ '2026-06-19 00:00:00-06';
      CREATE TABLE IF NOT EXISTS locked_launch_events (
        id bigserial PRIMARY KEY,
        session_id text NOT NULL REFERENCES locked_launch_sessions(id) ON DELETE CASCADE,
        event_type text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chasterstrike_demo_logs (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        source_type text NOT NULL CHECK (source_type IN ('upload', 'share_code')),
        file_name text,
        demo_sha256 text NOT NULL,
        player_query text NOT NULL,
        player_steam_id text NOT NULL,
        player_name text NOT NULL,
        map_name text,
        preset text NOT NULL CHECK (preset IN ('merciful', 'balanced', 'strict')),
        stats jsonb NOT NULL DEFAULT '{}'::jsonb,
        planned_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        chaster_lock_id text,
        action_status text NOT NULL DEFAULT 'pending' CHECK (action_status IN ('pending', 'processing', 'applied', 'partial', 'failed', 'skipped')),
        applied_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        action_error text,
        analyzed_at timestamptz NOT NULL DEFAULT now(),
        applied_at timestamptz,
        UNIQUE (account_id, demo_sha256, player_steam_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_demo_logs_account_time
        ON chasterstrike_demo_logs(account_id, analyzed_at DESC);
      CREATE TABLE IF NOT EXISTS chasterstrike_share_codes (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        steam_id text NOT NULL,
        share_code_hash text NOT NULL,
        share_code_cipher text NOT NULL,
        share_code_hint text NOT NULL,
        source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'steam_history')),
        status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'analyzed', 'expired', 'failed')),
        analysis_id text REFERENCES chasterstrike_demo_logs(id) ON DELETE SET NULL,
        discovered_at timestamptz NOT NULL DEFAULT now(),
        analyzed_at timestamptz,
        last_attempt_at timestamptz,
        last_error text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, share_code_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_share_codes_account_status
        ON chasterstrike_share_codes(account_id, status, discovered_at DESC);
      CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        steam_id text NOT NULL,
        game_auth_code_cipher text NOT NULL,
        current_share_code_cipher text NOT NULL,
        current_share_code_hash text NOT NULL,
        current_share_code_hint text NOT NULL,
        connection_status text NOT NULL DEFAULT 'ready' CHECK (connection_status IN ('ready', 'needs_attention', 'rate_limited')),
        last_sync_at timestamptz,
        next_sync_at timestamptz,
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles (
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        lock_id text NOT NULL,
        connected_role text NOT NULL DEFAULT 'wearer' CHECK (connected_role IN ('wearer', 'keyholder', 'visitor')),
        lock_title text,
        lock_status text,
        wearer_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
        keyholder_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
        synced_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, lock_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chasterstrike_lock_profiles_account_sync
        ON chasterstrike_lock_profiles(account_id, synced_at DESC);
      CREATE TABLE IF NOT EXISTS web_sessions (
        token text PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
        last_seen_at timestamptz,
        user_agent text,
        ip_address text,
        browser_name text,
        device_name text
      );
      ALTER TABLE web_sessions
        ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days'),
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS user_agent text,
        ADD COLUMN IF NOT EXISTS ip_address text,
        ADD COLUMN IF NOT EXISTS browser_name text,
        ADD COLUMN IF NOT EXISTS device_name text;
      ALTER TABLE web_sessions
        ALTER COLUMN expires_at SET DEFAULT (now() + INTERVAL '${SESSION_TTL_DAYS} days');
      CREATE TABLE IF NOT EXISTS integration_access_tokens (
        id text PRIMARY KEY,
        provider text NOT NULL,
        provider_user_id text NOT NULL,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        token_hash text NOT NULL UNIQUE,
        device_id text,
        display_name text,
        scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz,
        token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
        revoked_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE integration_access_tokens
        ADD COLUMN IF NOT EXISTS provider_user_id text,
        ADD COLUMN IF NOT EXISTS device_id text,
        ADD COLUMN IF NOT EXISTS display_name text,
        ADD COLUMN IF NOT EXISTS scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '${WEBFISHING_TOKEN_TTL_DAYS_VALUE} days'),
        ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      DROP TABLE IF EXISTS integration_save_mirrors;
      CREATE TABLE IF NOT EXISTS webfishing_profiles (
        account_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        provider_user_id text NOT NULL,
        profile_slot text NOT NULL DEFAULT 'cloud',
        status text NOT NULL DEFAULT 'illicit_profile',
        avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
        server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
        tutorial_skipped boolean NOT NULL DEFAULT true,
        local_save_deleted_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_synced_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE webfishing_profiles
        ADD COLUMN IF NOT EXISTS provider_user_id text,
        ADD COLUMN IF NOT EXISTS profile_slot text NOT NULL DEFAULT 'cloud',
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'illicit_profile',
        ADD COLUMN IF NOT EXISTS avatar_loadout jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS server_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS tutorial_skipped boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS local_save_deleted_at timestamptz,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS last_synced_at timestamptz NOT NULL DEFAULT now();
      ALTER TABLE webfishing_profiles ALTER COLUMN profile_slot SET DEFAULT 'cloud';
      UPDATE webfishing_profiles SET profile_slot = 'cloud' WHERE profile_slot IN ('slot_0', 'slot_4') AND status = 'illicit_profile';
      CREATE TABLE IF NOT EXISTS webfishing_item_definitions (
        item_id text PRIMARY KEY,
        name text NOT NULL,
        category text NOT NULL DEFAULT 'cosmetic',
        rarity text NOT NULL DEFAULT 'Common',
        tradable boolean NOT NULL DEFAULT true,
        marketable boolean NOT NULL DEFAULT true,
        repairable boolean NOT NULL DEFAULT true,
        properties jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE webfishing_item_definitions
        ADD COLUMN IF NOT EXISTS name text,
        ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'cosmetic',
        ADD COLUMN IF NOT EXISTS rarity text NOT NULL DEFAULT 'Common',
        ADD COLUMN IF NOT EXISTS tradable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS marketable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS repairable boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS webfishing_season_stats (
        season_id text NOT NULL DEFAULT 'season-0',
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        fish_caught bigint NOT NULL DEFAULT 0,
        fish_sold bigint NOT NULL DEFAULT 0,
        total_sales numeric(20,3) NOT NULL DEFAULT 0,
        shop_purchases bigint NOT NULL DEFAULT 0,
        shop_spent numeric(20,3) NOT NULL DEFAULT 0,
        quests_completed bigint NOT NULL DEFAULT 0,
        species_discovered integer NOT NULL DEFAULT 0,
        titles_unlocked integer NOT NULL DEFAULT 0,
        cosmetics_owned integer NOT NULL DEFAULT 0,
        compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
        completed boolean NOT NULL DEFAULT false,
        last_seen_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (season_id, steam_id)
      );
      ALTER TABLE webfishing_season_stats
        ADD COLUMN IF NOT EXISTS fish_caught bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS fish_sold bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS total_sales numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS shop_purchases bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS shop_spent numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS quests_completed bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS species_discovered integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS titles_unlocked integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cosmetics_owned integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS compendium jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS webfishing_game_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        token_id text NOT NULL REFERENCES integration_access_tokens(id) ON DELETE CASCADE,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        provider_user_id text NOT NULL,
        device_id text,
        instance_origin text NOT NULL,
        instance_key text NOT NULL,
        mod_version text,
        game_build text,
        status text NOT NULL DEFAULT 'active',
        event_sequence bigint NOT NULL DEFAULT 0,
        event_nonce_hash text NOT NULL,
        lobby_id text,
        lobby_owner_steam_id text,
        lobby_open boolean NOT NULL DEFAULT false,
        risk_score integer NOT NULL DEFAULT 0,
        risk_reason text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        started_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz
      );
      ALTER TABLE webfishing_game_sessions
        ADD COLUMN IF NOT EXISTS instance_origin text,
        ADD COLUMN IF NOT EXISTS instance_key text,
        ADD COLUMN IF NOT EXISTS mod_version text,
        ADD COLUMN IF NOT EXISTS game_build text,
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS event_sequence bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS event_nonce_hash text,
        ADD COLUMN IF NOT EXISTS lobby_id text,
        ADD COLUMN IF NOT EXISTS lobby_owner_steam_id text,
        ADD COLUMN IF NOT EXISTS lobby_open boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS risk_reason text,
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS ended_at timestamptz;
      CREATE TABLE IF NOT EXISTS webfishing_economy_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        client_event_id uuid NOT NULL UNIQUE,
        session_id uuid NOT NULL REFERENCES webfishing_game_sessions(id) ON DELETE CASCADE,
        account_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        sequence bigint NOT NULL,
        event_type text NOT NULL,
        native_item_id text,
        item_id text,
        local_ref text,
        inventory_instance_id uuid,
        quantity integer NOT NULL DEFAULT 1,
        declared_amount numeric(20,3) NOT NULL DEFAULT 0,
        approved_amount numeric(20,3) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'pending',
        reason text,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        consumed_at timestamptz,
        UNIQUE (session_id, sequence)
      );
      ALTER TABLE webfishing_economy_events
        ADD COLUMN IF NOT EXISTS local_ref text,
        ADD COLUMN IF NOT EXISTS inventory_instance_id uuid,
        ADD COLUMN IF NOT EXISTS consumed_at timestamptz;
      CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_account_active
        ON webfishing_game_sessions(account_id, status, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_sessions_instance_lobby
        ON webfishing_game_sessions(instance_key, lobby_open, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_events_account_created
        ON webfishing_economy_events(account_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_web_sessions_token_created_at ON web_sessions(token, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id ON web_sessions(steam_id);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_login_username_normalized ON players(login_username_normalized) WHERE login_username_normalized IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_players_email_normalized ON players(email_normalized) WHERE email_normalized IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_uid ON players(uid) WHERE uid IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_players_vanity_slug ON players(vanity_slug) WHERE vanity_slug IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_players_uid_public ON players(uid) WHERE hide_from_leaderboard = false;
      CREATE INDEX IF NOT EXISTS idx_players_uid_active_public ON players(uid) WHERE hide_from_leaderboard = false AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_b1_inventory_cache_synced ON b1_inventory_cache(synced_at NULLS FIRST);
    CREATE INDEX IF NOT EXISTS idx_player_emotes_steam_updated ON player_emotes(steam_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_messages_channel_created ON chat_messages(channel, created_at DESC) WHERE recipient_steam_id IS NULL AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_messages_dm_created ON chat_messages(steam_id, recipient_steam_id, created_at DESC) WHERE recipient_steam_id IS NOT NULL AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_chat_dm_threads_account_recent ON chat_dm_threads(account_id, last_opened_at DESC, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_dm_threads_contact ON chat_dm_threads(contact_account_id);
    CREATE INDEX IF NOT EXISTS idx_chat_reactions_message ON chat_reactions(message_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_bans_expires ON chat_bans(expires_at);
    CREATE INDEX IF NOT EXISTS idx_chat_blocked_terms_enabled ON chat_blocked_terms(enabled);
    CREATE INDEX IF NOT EXISTS idx_auth_identities_account_id ON auth_identities(account_id);
      CREATE INDEX IF NOT EXISTS idx_auth_identities_email_normalized ON auth_identities(email_normalized) WHERE email_normalized IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_oauth_tokens_account_id ON oauth_tokens(account_id);
      CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_account_id ON locked_launch_sessions(account_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_locked_launch_events_session_id ON locked_launch_events(session_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_account ON integration_access_tokens(account_id, provider, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_integration_access_tokens_provider_user ON integration_access_tokens(provider, provider_user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_profiles_provider_user ON webfishing_profiles(provider_user_id, last_synced_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webfishing_item_definitions_category ON webfishing_item_definitions(category, rarity, item_id);
      CREATE INDEX IF NOT EXISTS idx_webfishing_season_stats_seen ON webfishing_season_stats(last_seen_at DESC);
      CREATE TABLE IF NOT EXISTS active_effects (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        effect_type text NOT NULL,
        multiplier numeric(12,5) NOT NULL DEFAULT 1,
        remaining_uses integer,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE active_effects ALTER COLUMN remaining_uses DROP NOT NULL;
      DELETE FROM active_effects a
      USING active_effects b
      WHERE a.steam_id = b.steam_id
        AND a.effect_type = b.effect_type
        AND a.id > b.id;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_active_effects_steam_type ON active_effects(steam_id, effect_type);
      CREATE TABLE IF NOT EXISTS profile_identity_claims (
        inventory_instance_id uuid PRIMARY KEY,
        claim_type text NOT NULL CHECK (claim_type IN ('display_name', 'vanity_url')),
        claim_value text NOT NULL,
        normalized_value text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (claim_type, normalized_value)
      );
      UPDATE players SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
      UPDATE auth_identities SET email_normalized = lower(email) WHERE email IS NOT NULL AND email_normalized IS NULL;
      ALTER TABLE daily_spins
        ADD COLUMN IF NOT EXISTS spin_type text NOT NULL DEFAULT 'day',
        ADD COLUMN IF NOT EXISTS streak integer NOT NULL DEFAULT 0;
      ALTER TABLE daily_spins DROP CONSTRAINT IF EXISTS daily_spins_pkey;
      ALTER TABLE daily_spins ADD PRIMARY KEY (steam_id, spin_type);
      DO $inventory_migration$
      DECLARE
        dependency record;
      BEGIN
        FOR dependency IN
          SELECT c.conrelid::regclass AS table_name,
                 c.conname AS constraint_name,
                 child_column.attname AS column_name
          FROM pg_constraint c
          JOIN pg_attribute child_column
            ON child_column.attrelid = c.conrelid
           AND child_column.attnum = c.conkey[1]
          JOIN pg_attribute parent_column
            ON parent_column.attrelid = c.confrelid
           AND parent_column.attnum = c.confkey[1]
          WHERE c.contype = 'f'
            AND c.confrelid = 'items'::regclass
            AND cardinality(c.conkey) = 1
            AND cardinality(c.confkey) = 1
            AND parent_column.attname = 'id'
        LOOP
          EXECUTE format(
            'ALTER TABLE %s DROP CONSTRAINT %I',
            dependency.table_name,
            dependency.constraint_name
          );
          EXECUTE format(
            'ALTER TABLE %s ALTER COLUMN %I TYPE text USING %I::text',
            dependency.table_name,
            dependency.column_name,
            dependency.column_name
          );
        END LOOP;
      END
      $inventory_migration$;

      ALTER TABLE user_inventory ALTER COLUMN item_id TYPE text USING item_id::text;
      ALTER TABLE shop_items ALTER COLUMN item_id TYPE text USING item_id::text;
      ALTER TABLE items ALTER COLUMN id DROP DEFAULT;
      ALTER TABLE items ALTER COLUMN id TYPE text USING id::text;
      ALTER TABLE items
        ADD COLUMN IF NOT EXISTS domain text NOT NULL DEFAULT 'Arcade',
        ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Collectible',
        ADD COLUMN IF NOT EXISTS stack_policy text NOT NULL DEFAULT 'instance',
        ADD COLUMN IF NOT EXISTS collection_key text,
        ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS progression jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE items DROP CONSTRAINT IF EXISTS items_stack_policy_check;
      ALTER TABLE items ADD CONSTRAINT items_stack_policy_check CHECK (stack_policy IN ('instance', 'stack', 'material'));
      UPDATE items
      SET domain = CASE
            WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'WEBFISHING'
            WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'Pool'
            WHEN type = 'idler_utility' THEN 'Idler'
            ELSE COALESCE(NULLIF(domain, ''), 'Arcade')
          END,
          category = CASE
            WHEN type IN ('utility', 'idler_utility', 'scratcher', 'lottery_ticket', 'webfishing_bait') THEN 'Utility'
            WHEN type IN ('cue', 'webfishing_tool') THEN 'Equipment'
            WHEN type IN ('ball', 'cue_ball', 'trail', 'felt', 'webfishing_cosmetic') THEN 'Style'
            ELSE COALESCE(NULLIF(category, ''), 'Collectible')
          END,
          collection_key = COALESCE(NULLIF(collection_key, ''),
            CASE
              WHEN id::text LIKE 'webfishing:%' OR type LIKE 'webfishing_%' THEN 'webfishing'
              WHEN type IN ('cue', 'cue_ball', 'felt') THEN 'pool'
              WHEN type = 'idler_utility' THEN 'idler'
              ELSE 'arcade'
            END);
      UPDATE items
      SET stack_policy = 'stack', category = 'Utility'
      WHERE id IN (
        'repairKit', 'nameColorChange', 'nameFontChange',
        'coinBooster2x', 'coinBooster3x', 'coinBooster5x', 'coinBooster10x',
        'coinBooster25x', 'coinBooster50x', 'coinBooster100x'
      ) OR lower(id) LIKE '%scratcher';
      ALTER TABLE user_inventory
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy',
        ADD COLUMN IF NOT EXISTS acquired_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS wear_float numeric(6,5) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS wear_class text NOT NULL DEFAULT 'vintage',
        ADD COLUMN IF NOT EXISTS instance_id uuid NOT NULL DEFAULT gen_random_uuid(),
        ADD COLUMN IF NOT EXISTS acquisition_float numeric(6,5),
        ADD COLUMN IF NOT EXISTS repair_count integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS item_quality text NOT NULL DEFAULT 'vintage',
        ADD COLUMN IF NOT EXISTS paint_index integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS paint_seed integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS acquisition_season text NOT NULL DEFAULT 'Pre-Alpha Artifact',
        ADD COLUMN IF NOT EXISTS favorite boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS protected boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS nickname text,
        ADD COLUMN IF NOT EXISTS binding text NOT NULL DEFAULT 'unbound',
        ADD COLUMN IF NOT EXISTS mastery_xp bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS mastery_level integer NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS use_count bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS traits jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS last_used_at timestamptz,
        ADD COLUMN IF NOT EXISTS broken_at timestamptz,
        ADD COLUMN IF NOT EXISTS stackable boolean NOT NULL DEFAULT false;
      UPDATE user_inventory
      SET item_quality = CASE
            WHEN wear_class = 'default' THEN 'default'
            WHEN item_quality IN ('haunted_standard', 'haunted_genuine', 'haunted_vintage') THEN item_quality
            WHEN wear_class = 'vintage' THEN 'vintage'
            WHEN item_quality NOT IN ('standard', 'genuine', 'vintage') THEN 'standard'
            ELSE item_quality
          END,
          acquisition_float = CASE WHEN wear_class = 'wear' THEN COALESCE(acquisition_float, wear_float) ELSE NULL END,
          broken_at = CASE
            WHEN wear_class = 'wear' AND wear_float >= 1 AND item_quality IN ('standard', 'haunted_standard')
              THEN COALESCE(broken_at, updated_at, now())
            ELSE NULL
          END;
      UPDATE user_inventory
      SET wear_class = 'none',
          wear_float = 0,
          acquisition_float = NULL,
          broken_at = NULL
      WHERE item_id IN (
        'webfishing:tool:simple_fishing_rod',
        'webfishing:bait:quality_worms',
        'webfishing:collectible:tide_title'
      );
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_quality_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_quality_check
        CHECK (item_quality IN ('standard', 'genuine', 'vintage', 'default', 'haunted_standard', 'haunted_genuine', 'haunted_vintage'));
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_steam_id_item_id_key;
      CREATE TABLE IF NOT EXISTS user_loadout (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        ball_item_id text NOT NULL DEFAULT 'clash',
        ball_instance_id uuid,
        trail_item_id text NOT NULL DEFAULT 'none',
        trail_instance_id uuid,
        cue_item_id text NOT NULL DEFAULT 'defaultCue',
        cue_instance_id uuid,
        cue_ball_item_id text NOT NULL DEFAULT 'defaultCueBall',
        cue_ball_instance_id uuid,
        felt_item_id text NOT NULL DEFAULT 'greenFelt',
        felt_instance_id uuid,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_loadout
        ADD COLUMN IF NOT EXISTS cue_ball_item_id text NOT NULL DEFAULT 'defaultCueBall',
        ADD COLUMN IF NOT EXISTS felt_item_id text NOT NULL DEFAULT 'greenFelt',
        ADD COLUMN IF NOT EXISTS ball_instance_id uuid,
        ADD COLUMN IF NOT EXISTS trail_instance_id uuid,
        ADD COLUMN IF NOT EXISTS cue_instance_id uuid,
        ADD COLUMN IF NOT EXISTS cue_ball_instance_id uuid,
        ADD COLUMN IF NOT EXISTS felt_instance_id uuid;
      UPDATE user_loadout ul SET ball_instance_id = (
        SELECT ui.instance_id FROM user_inventory ui
        WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.ball_item_id
          AND ui.status = 'active' AND ui.quantity > 0
        ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
      ) WHERE ul.ball_instance_id IS NULL AND ul.ball_item_id <> 'clash';
      UPDATE user_loadout ul SET trail_instance_id = (
        SELECT ui.instance_id FROM user_inventory ui
        WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.trail_item_id
          AND ui.status = 'active' AND ui.quantity > 0
        ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
      ) WHERE ul.trail_instance_id IS NULL AND ul.trail_item_id <> 'none';
      UPDATE user_loadout ul SET cue_instance_id = (
        SELECT ui.instance_id FROM user_inventory ui
        WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.cue_item_id
          AND ui.status = 'active' AND ui.quantity > 0
        ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
      ) WHERE ul.cue_instance_id IS NULL AND ul.cue_item_id <> 'defaultCue';
      UPDATE user_loadout ul SET cue_ball_instance_id = (
        SELECT ui.instance_id FROM user_inventory ui
        WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.cue_ball_item_id
          AND ui.status = 'active' AND ui.quantity > 0
        ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
      ) WHERE ul.cue_ball_instance_id IS NULL AND ul.cue_ball_item_id <> 'defaultCueBall';
      UPDATE user_loadout ul SET felt_instance_id = (
        SELECT ui.instance_id FROM user_inventory ui
        WHERE ui.steam_id = ul.steam_id AND ui.item_id = ul.felt_item_id
          AND ui.status = 'active' AND ui.quantity > 0
        ORDER BY ui.updated_at DESC, ui.instance_id LIMIT 1
      ) WHERE ul.felt_instance_id IS NULL AND ul.felt_item_id <> 'greenFelt';
      CREATE TABLE IF NOT EXISTS auction_listings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        seller_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        price numeric(18, 2) NOT NULL CHECK (price > 0),
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        sold_at timestamptz,
        buyer_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL
      );
      ALTER TABLE auction_listings
        ADD COLUMN IF NOT EXISTS inventory_instance_id uuid;
      CREATE TABLE IF NOT EXISTS buy_orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        buyer_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        price numeric(18, 2) NOT NULL CHECK (price > 0),
        status text NOT NULL DEFAULT 'active',
        escrowed boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        filled_at timestamptz,
        seller_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL
      );
      ALTER TABLE buy_orders
        ADD COLUMN IF NOT EXISTS escrowed boolean NOT NULL DEFAULT false;
      -- Guarded like start-up.sql: an unconditional ALTER/DROP TRIGGER locks
      -- transactions and blocks every live coin write during deploys.
      DO $txcols$
      BEGIN
        IF (SELECT count(*) FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'transactions'
              AND column_name IN ('metadata', 'balance_after', 'counterparty_id', 'reference_id')) < 4 THEN
          ALTER TABLE transactions
            ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
            ADD COLUMN IF NOT EXISTS balance_after numeric(20,3),
            ADD COLUMN IF NOT EXISTS counterparty_id text,
            ADD COLUMN IF NOT EXISTS reference_id text;
        END IF;
      END $txcols$;
      CREATE OR REPLACE FUNCTION capture_transaction_receipt_balance()
      RETURNS trigger
      LANGUAGE plpgsql
      SET search_path = omerta, public
      AS $$
      BEGIN
        IF NEW.balance_after IS NULL THEN
          NEW.balance_after := (SELECT balance FROM players WHERE steam_id = NEW.steam_id);
        END IF;
        RETURN NEW;
      END;
      $$;
      DO $txtrigger$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_trigger
          WHERE tgname = 'transactions_capture_balance'
            AND tgrelid = to_regclass('transactions')
            AND NOT tgisinternal
        ) THEN
          CREATE TRIGGER transactions_capture_balance
            BEFORE INSERT ON transactions
            FOR EACH ROW EXECUTE FUNCTION capture_transaction_receipt_balance();
        END IF;
      END $txtrigger$;
      CREATE TABLE IF NOT EXISTS economy_treasury (
        id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        balance numeric(20,3) NOT NULL DEFAULT 0 CHECK (balance >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO economy_treasury (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
      CREATE TABLE IF NOT EXISTS economy_treasury_events (
        id bigserial PRIMARY KEY,
        amount numeric(20,3) NOT NULL,
        reason text NOT NULL,
        steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        reference_id text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS coin_bonds (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        principal numeric(20,3) NOT NULL CHECK (principal > 0),
        yield_rate numeric(8,6) NOT NULL CHECK (yield_rate >= 0),
        term_days integer NOT NULL CHECK (term_days > 0),
        matures_at timestamptz NOT NULL,
        claimed_at timestamptz,
        principal_paid numeric(20,3) NOT NULL DEFAULT 0,
        yield_paid numeric(20,3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS coin_gift_vouchers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        sender_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        recipient_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        claimed_by_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        code_hash text NOT NULL UNIQUE,
        amount numeric(20,3) NOT NULL CHECK (amount > 0),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','claimed','cancelled','expired')),
        expires_at timestamptz NOT NULL,
        claimed_at timestamptz,
        cancelled_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS commodity_orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        creator_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        side text NOT NULL CHECK (side IN ('buy','sell')),
        item_id text NOT NULL,
        unit_price numeric(20,3) NOT NULL CHECK (unit_price > 0),
        quantity_original integer NOT NULL CHECK (quantity_original > 0),
        quantity_remaining integer NOT NULL CHECK (quantity_remaining >= 0),
        escrow_coins numeric(20,3) NOT NULL DEFAULT 0 CHECK (escrow_coins >= 0),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','filled','cancelled')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        closed_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_coin_bonds_owner ON coin_bonds(steam_id, claimed_at, matures_at);
      CREATE INDEX IF NOT EXISTS idx_coin_gifts_sender ON coin_gift_vouchers(sender_steam_id, status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_coin_gifts_recipient ON coin_gift_vouchers(recipient_steam_id, status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_commodity_orders_book ON commodity_orders(item_id, side, status, unit_price, created_at);
      CREATE INDEX IF NOT EXISTS idx_transactions_receipts ON transactions(steam_id, created_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS clicker_stats (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        clicks bigint NOT NULL DEFAULT 0,
        pending numeric(18, 2) NOT NULL DEFAULT 0,
        prestige integer NOT NULL DEFAULT 0,
        mastery integer NOT NULL DEFAULT 0,
        last_claim_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE clicker_stats
        ADD COLUMN IF NOT EXISTS mastery integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS upgrades jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS total_earned numeric(18, 3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS last_tick_at timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS inventory_trade_up_contracts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        signer_username text NOT NULL,
        input_instance_ids uuid[] NOT NULL,
        input_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
        output_instance_id uuid,
        output_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        accepted_terms_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS inventory_materials (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        material_id text NOT NULL,
        quantity bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, material_id)
      );
      CREATE TABLE IF NOT EXISTS inventory_discoveries (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        item_id text NOT NULL,
        first_acquired_at timestamptz NOT NULL DEFAULT now(),
        last_acquired_at timestamptz NOT NULL DEFAULT now(),
        acquisition_count bigint NOT NULL DEFAULT 1,
        crafted_count bigint NOT NULL DEFAULT 0,
        salvaged_count bigint NOT NULL DEFAULT 0,
        mastery_peak integer NOT NULL DEFAULT 1,
        PRIMARY KEY (steam_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS inventory_events (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        instance_id uuid,
        item_id text,
        event_type text NOT NULL,
        event_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS inventory_workshop_progress (
        steam_id text PRIMARY KEY REFERENCES players(steam_id) ON DELETE CASCADE,
        xp bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
        level integer NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 100),
        total_salvaged bigint NOT NULL DEFAULT 0 CHECK (total_salvaged >= 0),
        total_crafted bigint NOT NULL DEFAULT 0 CHECK (total_crafted >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_binding_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_binding_check
        CHECK (binding IN ('unbound', 'account', 'game'));
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_mastery_level_check;
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_mastery_level_check
        CHECK (mastery_level BETWEEN 1 AND 100);
      UPDATE user_inventory
      SET provenance = jsonb_build_object(
            'origin', COALESCE(NULLIF(source, ''), 'legacy'),
            'firstOwner', steam_id,
            'backfilled', true
          )
      WHERE provenance IS NULL OR provenance = '{}'::jsonb;
      CREATE INDEX IF NOT EXISTS idx_inventory_materials_player ON inventory_materials(steam_id, material_id);
      CREATE INDEX IF NOT EXISTS idx_inventory_discoveries_player ON inventory_discoveries(steam_id, last_acquired_at DESC);
      CREATE INDEX IF NOT EXISTS idx_inventory_events_player_time ON inventory_events(steam_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_user_inventory_player_preferences ON user_inventory(steam_id, favorite DESC, protected DESC, updated_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_mines_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        bet numeric(18, 3) NOT NULL CHECK (bet > 0),
        mine_count integer NOT NULL CHECK (mine_count BETWEEN 1 AND 24),
        mine_positions integer[] NOT NULL,
        revealed_positions integer[] NOT NULL DEFAULT '{}',
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','lost','cashed_out')),
        payout numeric(18, 3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_mines_player_active
        ON arcade_mines_sessions (steam_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_crash_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        bet numeric(18, 3) NOT NULL CHECK (bet > 0),
        crash_point numeric(12, 6) NOT NULL CHECK (crash_point >= 1),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','crashed','cashed_out')),
        cashout_multiplier numeric(12, 6),
        payout numeric(18, 3) NOT NULL DEFAULT 0,
        started_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_crash_player_active
        ON arcade_crash_sessions (steam_id, status, started_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_pool_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        mode text NOT NULL DEFAULT '8-ball',
        opponent text NOT NULL DEFAULT 'bot:normal',
        stake numeric(18, 3) NOT NULL DEFAULT 0,
        reward numeric(18, 3) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','won','lost','expired')),
        created_at timestamptz NOT NULL DEFAULT now(),
        settled_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS idx_arcade_pool_player_active
        ON arcade_pool_sessions (steam_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS arcade_typing_results (
        id bigserial PRIMARY KEY,
        challenge_id uuid NOT NULL UNIQUE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        mode text NOT NULL CHECK (mode IN ('time','sprint','quote')),
        difficulty text NOT NULL CHECK (difficulty IN ('normal','expert','master')),
        duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1000 AND 600000),
        chars_typed integer NOT NULL DEFAULT 0,
        correct_chars integer NOT NULL DEFAULT 0,
        errors integer NOT NULL DEFAULT 0,
        wpm numeric(8,2) NOT NULL DEFAULT 0,
        raw_wpm numeric(8,2) NOT NULL DEFAULT 0,
        accuracy numeric(6,2) NOT NULL DEFAULT 0,
        consistency numeric(6,2) NOT NULL DEFAULT 0,
        completed boolean NOT NULL DEFAULT false,
        ranked boolean NOT NULL DEFAULT false,
        input_device text NOT NULL DEFAULT 'desktop' CHECK (input_device IN ('desktop','mobile')),
        reward numeric(20,3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE arcade_typing_results
        ADD COLUMN IF NOT EXISTS input_device text NOT NULL DEFAULT 'desktop';
      CREATE INDEX IF NOT EXISTS idx_arcade_typing_player_time
        ON arcade_typing_results (steam_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_arcade_typing_ranked_wpm
        ON arcade_typing_results (wpm DESC, created_at ASC)
        WHERE ranked = true;
      CREATE TABLE IF NOT EXISTS pool_matches (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        opponent text,
        mode text NOT NULL DEFAULT '8-ball',
        won boolean NOT NULL DEFAULT false,
        stake numeric(18, 2) NOT NULL DEFAULT 0,
        reward numeric(18, 2) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS user_activity_log (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        action text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS trade_offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        from_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        to_user text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        from_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        to_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (from_user <> to_user)
      );
      CREATE TABLE IF NOT EXISTS trade_follows (
        follower_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        followed_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_steam_id, followed_steam_id),
        CHECK (follower_steam_id <> followed_steam_id)
      );
      CREATE TABLE IF NOT EXISTS trade_candidate_hides (
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        hidden_steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (steam_id, hidden_steam_id),
        CHECK (steam_id <> hidden_steam_id)
      );
      CREATE TABLE IF NOT EXISTS promo_codes (
        code text PRIMARY KEY,
        code_hash text,
        active boolean NOT NULL DEFAULT true,
        reward_coins numeric(18, 2) NOT NULL DEFAULT 0,
        reward_item_id text,
        reward_quantity integer NOT NULL DEFAULT 0,
        reward_quality text NOT NULL DEFAULT 'genuine',
        reward_items jsonb NOT NULL DEFAULT '[]'::jsonb,
        per_account_limit integer NOT NULL DEFAULT 1,
        max_redemptions integer,
        starts_at timestamptz,
        ends_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE promo_codes
        ADD COLUMN IF NOT EXISTS code_hash text,
        ADD COLUMN IF NOT EXISTS reward_items jsonb NOT NULL DEFAULT '[]'::jsonb;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_promo_codes_code_hash
        ON promo_codes(code_hash)
        WHERE code_hash IS NOT NULL;
      CREATE TABLE IF NOT EXISTS promo_code_redemptions (
        code text NOT NULL REFERENCES promo_codes(code) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        redemption_number integer NOT NULL DEFAULT 1,
        reward_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        redeemed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (code, steam_id, redemption_number)
      );
      -- Promo codes are intentionally not seeded here. Add real codes privately
      -- in Supabase so source access does not reveal active coupons.
      CREATE TABLE IF NOT EXISTS arcade_seasons (
        id text PRIMARY KEY,
        name text NOT NULL,
        starts_at timestamptz NOT NULL,
        ends_at timestamptz,
        active boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO arcade_seasons (id, name, starts_at, active)
      VALUES ('season-0', 'Season 0', TIMESTAMPTZ '2026-06-18 00:00:00-06', true)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, active = true;
      CREATE TABLE IF NOT EXISTS season_arcade_stats (
        season_id text NOT NULL REFERENCES arcade_seasons(id) ON DELETE CASCADE,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        pachinko_drops bigint NOT NULL DEFAULT 0,
        pachinko_wagered numeric(20,3) NOT NULL DEFAULT 0,
        pachinko_winnings numeric(20,3) NOT NULL DEFAULT 0,
        roulette_bets bigint NOT NULL DEFAULT 0,
        roulette_wagered numeric(20,3) NOT NULL DEFAULT 0,
        roulette_winnings numeric(20,3) NOT NULL DEFAULT 0,
        mines_games bigint NOT NULL DEFAULT 0,
        mines_wagered numeric(20,3) NOT NULL DEFAULT 0,
        mines_winnings numeric(20,3) NOT NULL DEFAULT 0,
        crash_games bigint NOT NULL DEFAULT 0,
        crash_wagered numeric(20,3) NOT NULL DEFAULT 0,
        crash_winnings numeric(20,3) NOT NULL DEFAULT 0,
        pool_games bigint NOT NULL DEFAULT 0,
        pool_wins bigint NOT NULL DEFAULT 0,
        pool_wagered numeric(20,3) NOT NULL DEFAULT 0,
        pool_winnings numeric(20,3) NOT NULL DEFAULT 0,
        clicker_clicks bigint NOT NULL DEFAULT 0,
        clicker_claimed numeric(20,3) NOT NULL DEFAULT 0,
        trade_ups bigint NOT NULL DEFAULT 0,
        promo_redemptions bigint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (season_id, steam_id)
      );
      CREATE TABLE IF NOT EXISTS pachinko_daily_activity (
        activity_date date PRIMARY KEY,
        drops bigint NOT NULL DEFAULT 0,
        wagered numeric(20,3) NOT NULL DEFAULT 0,
        winnings numeric(20,3) NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS lottery_draws (
        id bigserial PRIMARY KEY,
        name text NOT NULL DEFAULT 'Lottery',
        ticket_price numeric(20,3) NOT NULL DEFAULT ${LOTTERY_TICKET_PRICE},
        jackpot numeric(20,3) NOT NULL DEFAULT ${LOTTERY_BASE_JACKPOT},
        tickets_sold integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'active',
        draw_date timestamptz,
        winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        winning_numbers jsonb,
        payout_total numeric(20,3) NOT NULL DEFAULT 0,
        rollover_amount numeric(20,3) NOT NULL DEFAULT 0,
        rollover_applied boolean NOT NULL DEFAULT false,
        settled_at timestamptz
      );
      CREATE TABLE IF NOT EXISTS lottery_tickets (
        id bigserial PRIMARY KEY,
        draw_id text NOT NULL,
        steam_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
        purchased_at timestamptz NOT NULL DEFAULT now(),
        matches smallint,
        prize_amount numeric(20,3) NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS lottery_contributions (
        id bigserial PRIMARY KEY,
        draw_id text,
        steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        amount numeric(20,3) NOT NULL CHECK (amount > 0),
        source text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE lottery_tickets
        ADD COLUMN IF NOT EXISTS draw_id text,
        ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS purchased_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS matches smallint,
        ADD COLUMN IF NOT EXISTS prize_amount numeric(20,3) NOT NULL DEFAULT 0;
      ALTER TABLE lottery_contributions
        ADD COLUMN IF NOT EXISTS draw_id text,
        ADD COLUMN IF NOT EXISTS steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS amount numeric(20,3) NOT NULL DEFAULT 0.100,
        ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'economy_sink',
        ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
      ALTER TABLE lottery_draws
        ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Lottery',
        ADD COLUMN IF NOT EXISTS ticket_price numeric(20,3) NOT NULL DEFAULT ${LOTTERY_TICKET_PRICE},
        ADD COLUMN IF NOT EXISTS jackpot numeric(20,3) NOT NULL DEFAULT ${LOTTERY_BASE_JACKPOT},
        ADD COLUMN IF NOT EXISTS tickets_sold integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS draw_date timestamptz,
        ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS winner_steam_id text REFERENCES players(steam_id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS winning_numbers jsonb,
        ADD COLUMN IF NOT EXISTS payout_total numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS rollover_amount numeric(20,3) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS rollover_applied boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS settled_at timestamptz;
      INSERT INTO lottery_draws (name, ticket_price, jackpot, draw_date, status)
      SELECT 'Community Lottery', ${LOTTERY_TICKET_PRICE}, ${LOTTERY_BASE_JACKPOT}, NOW() + INTERVAL '7 days', 'active'
      WHERE NOT EXISTS (
        SELECT 1 FROM lottery_draws WHERE status = 'active'
      );
      CREATE INDEX IF NOT EXISTS idx_lottery_draws_active ON lottery_draws (status, draw_date);
      CREATE INDEX IF NOT EXISTS idx_lottery_tickets_draw ON lottery_tickets (draw_id, purchased_at DESC);
      CREATE INDEX IF NOT EXISTS idx_lottery_contributions_draw ON lottery_contributions (draw_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_auction_listings_item_id ON auction_listings(item_id, status, price);
      CREATE INDEX IF NOT EXISTS idx_buy_orders_item_id ON buy_orders(item_id, status, price DESC);
      CREATE INDEX IF NOT EXISTS idx_trade_offers_users_status ON trade_offers(from_user, to_user, status, created_at DESC);
      DROP INDEX IF EXISTS ux_user_inventory_steam_item_status;
      UPDATE user_inventory
      SET stackable = true,
          wear_class = 'none', wear_float = 0, acquisition_float = NULL, broken_at = NULL,
          item_quality = 'standard', favorite = false, protected = false, nickname = NULL,
          binding = 'unbound', mastery_xp = 0, mastery_level = 1, use_count = 0
      WHERE item_id IN (
        'repairKit', 'nameColorChange', 'nameFontChange',
        'coinBooster2x', 'coinBooster3x', 'coinBooster5x', 'coinBooster10x',
        'coinBooster25x', 'coinBooster50x', 'coinBooster100x'
      ) OR lower(item_id) LIKE '%scratcher';
      INSERT INTO user_inventory
        (steam_id, item_id, quantity, status, source, acquired_at, updated_at, wear_float,
         wear_class, acquisition_float, repair_count, item_quality, paint_index, paint_seed, instance_id, acquisition_season,
         favorite, protected, nickname, binding, mastery_xp, mastery_level, use_count, traits, provenance, last_used_at, broken_at, stackable)
      SELECT ui.steam_id, ui.item_id, 1, ui.status, ui.source, ui.acquired_at, ui.updated_at,
             ui.wear_float, ui.wear_class, ui.acquisition_float, ui.repair_count,
             ui.item_quality, ui.paint_index, ui.paint_seed, gen_random_uuid(), ui.acquisition_season,
             ui.favorite, ui.protected, ui.nickname, ui.binding, ui.mastery_xp, ui.mastery_level, ui.use_count,
             ui.traits, ui.provenance, ui.last_used_at, ui.broken_at, false
      FROM user_inventory ui
      CROSS JOIN LATERAL generate_series(2, ui.quantity) copy_number
      WHERE ui.quantity > 1 AND ui.stackable = false;
      UPDATE user_inventory SET quantity = 1 WHERE quantity > 1 AND stackable = false;
      WITH stack_totals AS (
        SELECT steam_id, item_id, status,
               (array_agg(id ORDER BY acquired_at NULLS LAST, id::text))[1] AS keep_id,
               SUM(quantity)::integer AS total_quantity
        FROM user_inventory
        WHERE stackable = true
        GROUP BY steam_id, item_id, status
      )
      UPDATE user_inventory ui
      SET quantity = totals.total_quantity, updated_at = NOW()
      FROM stack_totals totals
      WHERE ui.id = totals.keep_id;
      WITH stack_rows AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY steam_id, item_id, status
          ORDER BY acquired_at NULLS LAST, id::text
        ) AS row_number
        FROM user_inventory
        WHERE stackable = true
      )
      DELETE FROM user_inventory ui
      USING stack_rows rows
      WHERE ui.id = rows.id AND rows.row_number > 1;
      INSERT INTO inventory_discoveries
        (steam_id, item_id, first_acquired_at, last_acquired_at, acquisition_count, mastery_peak)
      SELECT steam_id, item_id, MIN(acquired_at), MAX(acquired_at), COUNT(*)::bigint, MAX(mastery_level)
      FROM user_inventory
      GROUP BY steam_id, item_id
      ON CONFLICT (steam_id, item_id) DO UPDATE
      SET first_acquired_at = LEAST(inventory_discoveries.first_acquired_at, EXCLUDED.first_acquired_at),
          last_acquired_at = GREATEST(inventory_discoveries.last_acquired_at, EXCLUDED.last_acquired_at),
          acquisition_count = GREATEST(inventory_discoveries.acquisition_count, EXCLUDED.acquisition_count),
          mastery_peak = GREATEST(inventory_discoveries.mastery_peak, EXCLUDED.mastery_peak);
      ALTER TABLE user_inventory DROP CONSTRAINT IF EXISTS user_inventory_paint_seed_check;
      UPDATE user_inventory
      SET paint_index = abs(hashtext(instance_id::text || ':paint')::bigint) % 10000,
          paint_seed = abs(hashtext(instance_id::text || ':seed')::bigint) % 10000,
          acquisition_season = 'Pre-Alpha Artifact'
      WHERE item_quality = 'vintage';
      ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_paint_seed_check CHECK (paint_seed >= 0 AND paint_seed <= 9999);
      DO $$
      DECLARE target record;
      BEGIN
        FOR target IN SELECT * FROM (VALUES
          ('players','balance'), ('transactions','amount'), ('auction_listings','price'),
          ('buy_orders','price'), ('clicker_stats','pending'), ('pool_matches','stake'),
          ('pool_matches','reward'), ('promo_codes','reward_coins'), ('lottery_draws','ticket_price'),
          ('lottery_draws','jackpot'), ('pachinko_scores','score')
        ) AS columns_to_convert(table_name, column_name)
        LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = current_schema() AND c.table_name = target.table_name AND c.column_name = target.column_name) THEN
            EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(20,3) USING round(%I::numeric, 3)', target.table_name, target.column_name, target.column_name);
          END IF;
        END LOOP;
      END $$;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_instance_id ON user_inventory(instance_id);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_stack
        ON user_inventory(steam_id, item_id, status) WHERE stackable = true;
      CREATE INDEX IF NOT EXISTS idx_user_inventory_steam_status ON user_inventory(steam_id, status);
      CREATE INDEX IF NOT EXISTS idx_user_inventory_broken_expiry
        ON user_inventory(broken_at)
        WHERE status = 'active' AND wear_class = 'wear' AND wear_float >= 1;
      CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account ON promo_code_redemptions(steam_id, redeemed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pachinko_scores_steam_id ON pachinko_scores(steam_id);
      CREATE INDEX IF NOT EXISTS idx_transactions_zap_receipt ON transactions(steam_id, reference_id) WHERE reason = 'welcome_zap';
      CREATE INDEX IF NOT EXISTS idx_pool_matches_steam_id ON pool_matches(steam_id, created_at DESC);
    `);
}

module.exports = {
  DIRECT_SQL_FILES,
  HELD_MIGRATIONS,
  STARTUP_LOCK_TIMEOUT,
  STARTUP_STATEMENT_TIMEOUT,
  TAIL_MIGRATION_FILES,
  applyBootDdl,
  applyMigrationFiles,
  migrationFilesToRun,
  sqlFilesToRun,
  startupSqlWithTimeouts
};
