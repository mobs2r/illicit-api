-- Profile comments. Idempotent. Adds tables and indexes, and swaps one unique key
-- on chat_user_reports for a looser pair (see below). Apply with the postgres owner.
-- Held in support/schema-bootstrap.js until the owner approves and a fresh backup exists.
-- There is no BEGIN/COMMIT here: the migrate runner wraps the file in its own
-- transaction. By hand, run it as one transaction so SET LOCAL applies and a
-- failure rolls everything back:  psql -1 -v ON_ERROR_STOP=1 -f <this file>
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Deleting a comment removes its row at once. A report on it keeps a copy of
-- the text as evidence in chat_user_reports. Rows go with either account when
-- a player row is removed.
CREATE TABLE IF NOT EXISTS profile_comments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  author_id text NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS profile_comments_profile ON profile_comments(profile_id, id DESC);
CREATE INDEX IF NOT EXISTS profile_comments_author ON profile_comments(author_id, created_at DESC);

-- Reports on a comment use the existing chat report queue.
ALTER TABLE chat_user_reports ADD COLUMN IF NOT EXISTS profile_comment_id bigint
  REFERENCES profile_comments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS chat_user_reports_profile_comment ON chat_user_reports(profile_comment_id);

-- Chat reports stay one per (reporter, target). Profile reports are one per
-- (reporter, comment), so a profile report never blocks a chat report or the
-- other way round. The old table-wide (reporter, target) key is swapped for
-- the chat-only one. That widens the rule and touches no rows. Code that
-- names ON CONFLICT (reporter_id,target_id) WHERE channel <> 'profile' works
-- with both the old key and the new index, so it must ship before this runs.
CREATE UNIQUE INDEX IF NOT EXISTS chat_user_reports_chat_once
  ON chat_user_reports(reporter_id, target_id) WHERE channel <> 'profile';
CREATE UNIQUE INDEX IF NOT EXISTS chat_user_reports_profile_once
  ON chat_user_reports(reporter_id, profile_comment_id) WHERE channel = 'profile';
DO $$
DECLARE
  old_key text;
BEGIN
  SELECT c.conname INTO old_key
  FROM pg_constraint c
  WHERE c.conrelid = to_regclass('chat_user_reports')
    AND c.contype = 'u'
    AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
         FROM unnest(c.conkey) AS k(attnum)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) = ARRAY['reporter_id', 'target_id']
  LIMIT 1;
  IF old_key IS NOT NULL AND to_regclass('chat_user_reports_chat_once') IS NOT NULL THEN
    EXECUTE format('ALTER TABLE chat_user_reports DROP CONSTRAINT %I', old_key);
  END IF;
END
$$;

ALTER TABLE profile_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_comments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON profile_comments FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON profile_comments TO omerta_app;
DROP POLICY IF EXISTS profile_comments_app ON profile_comments;
CREATE POLICY profile_comments_app ON profile_comments
  FOR ALL TO omerta_app USING (true) WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON profile_comments TO service_role;
  END IF;
END
$$;

-- End of file. No COMMIT: the runner or psql -1 commits.
