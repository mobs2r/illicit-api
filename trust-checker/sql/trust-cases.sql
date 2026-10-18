-- Apply as the owner of the core schema, in one transaction. This is not a
-- supabase/migrations file: Atlantis does not have these functions.
--
-- trust_checker can read, insert, and update its own case rows, but a decided
-- row is not writable again. Sessions can be inserted and deleted so logout
-- works on every replica. Cache and cursor rows replace the per-service disk.
-- EXECUTE on core.review_trust lets a desk decision reach trust_scores.
-- The reviewer argument has to be an existing core.accounts illicit_id.

begin;

do $$
begin
  if to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text)') is null then
    raise exception 'core.review_trust(uuid,uuid,text,text,numeric,text) is missing';
  end if;
end $$;

create table if not exists core.trust_cases (
  id uuid primary key,
  illicit_id uuid not null,
  steam_id64 text not null,
  status text not null,
  score numeric,
  band text,
  db_score numeric,
  note text not null default '',
  signals jsonb not null default '[]'::jsonb,
  breakdown jsonb not null default '[]'::jsonb,
  audit jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trust_cases_status_check check (status in ('pending', 'confirmed', 'dismissed', 'disputed')),
  constraint trust_cases_steam_check check (steam_id64 ~ '^[0-9]{17}$'),
  constraint trust_cases_note_len check (char_length(note) <= 500)
);

create unique index if not exists trust_cases_one_pending
  on core.trust_cases (illicit_id)
  where status = 'pending';

create index if not exists trust_cases_illicit_id
  on core.trust_cases (illicit_id);

create table if not exists core.trust_sessions (
  session_id text primary key,
  csrf text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists core.trust_cache (
  cache_key text primary key,
  value jsonb not null,
  expires_at timestamptz not null
);

create index if not exists trust_cache_expires_at
  on core.trust_cache (expires_at);

create table if not exists core.trust_cursors (
  cursor_key text primary key,
  position integer not null,
  updated_at timestamptz not null default now(),
  constraint trust_cursors_position_check check (position >= 0)
);

do $$
declare
  rel text;
begin
  foreach rel in array array['trust_cases', 'trust_sessions', 'trust_cache', 'trust_cursors']
  loop
    execute format('revoke all on table core.%I from public', rel);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table core.%I from anon', rel);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on table core.%I from authenticated', rel);
    end if;
    execute format('alter table core.%I enable row level security', rel);
  end loop;
end $$;

grant select, insert, update on core.trust_cases to trust_checker;
grant select, insert, delete on core.trust_sessions to trust_checker;
grant select, insert, update, delete on core.trust_cache to trust_checker;
grant select, insert, update on core.trust_cursors to trust_checker;
grant execute on function core.review_trust(uuid, uuid, text, text, numeric, text) to trust_checker;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cases' and policyname = 'trust_checker_select_cases'
  ) then
    create policy trust_checker_select_cases
      on core.trust_cases for select to trust_checker using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cases' and policyname = 'trust_checker_insert_cases'
  ) then
    create policy trust_checker_insert_cases
      on core.trust_cases for insert to trust_checker
      with check (status = 'pending');
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cases' and policyname = 'trust_checker_update_pending_cases'
  ) then
    create policy trust_checker_update_pending_cases
      on core.trust_cases for update to trust_checker
      using (status = 'pending')
      with check (status in ('pending', 'confirmed', 'dismissed', 'disputed'));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_checker_select_sessions'
  ) then
    create policy trust_checker_select_sessions
      on core.trust_sessions for select to trust_checker using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_checker_insert_sessions'
  ) then
    create policy trust_checker_insert_sessions
      on core.trust_sessions for insert to trust_checker with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_checker_delete_sessions'
  ) then
    create policy trust_checker_delete_sessions
      on core.trust_sessions for delete to trust_checker using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cache' and policyname = 'trust_checker_all_cache'
  ) then
    create policy trust_checker_all_cache
      on core.trust_cache for all to trust_checker using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cursors' and policyname = 'trust_checker_select_cursors'
  ) then
    create policy trust_checker_select_cursors
      on core.trust_cursors for select to trust_checker using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cursors' and policyname = 'trust_checker_insert_cursors'
  ) then
    create policy trust_checker_insert_cursors
      on core.trust_cursors for insert to trust_checker with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cursors' and policyname = 'trust_checker_update_cursors'
  ) then
    create policy trust_checker_update_cursors
      on core.trust_cursors for update to trust_checker using (true) with check (true);
  end if;
end $$;

commit;
