-- Profile comments. Idempotent and add-only. Apply with the postgres owner.
-- Held in support/schema-bootstrap.js until the owner approves and a fresh backup exists.
-- There is no separate BEGIN/COMMIT because the migration runner wraps this file.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Deleting a comment removes the row, so its text does not linger.
-- Rows go with either account when a player row is removed.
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
