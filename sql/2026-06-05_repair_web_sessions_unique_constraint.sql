-- Remove legacy one-session-per-account constraints.
-- Old web_sessions tables may have a UNIQUE constraint/index on steam_id, which blocks
-- Steam/OAuth login when the same account signs in again.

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

CREATE INDEX IF NOT EXISTS idx_web_sessions_steam_id
  ON web_sessions(steam_id);
