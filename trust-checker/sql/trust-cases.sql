-- Apply as the owner of the core schema, in one transaction. This is not a
-- supabase/migrations file: Atlantis does not have these functions.
--
-- trust_checker is the scraper. It writes external bans (already granted),
-- pending case rows, the fetch cache, and the rotation cursor. It cannot
-- decide a case and it cannot EXECUTE review or appeal.
-- trust_desk reads cases, updates a pending row to a decision, stores session
-- hashes, and is the only role this script grants EXECUTE on
-- core.review_trust and core.appeal_trust.
-- The reviewer argument has to be an existing core.accounts illicit_id that
-- is an Omerta admin. When core.has_role(text, uuid, text) exists, that is
-- core.has_role('omerta', p_reviewer, 'admin'). The owner account satisfies
-- every role. Until that function exists, core.accounts.is_staff must be true.
-- Set the trust_desk password outside this file.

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
  session_hash text primary key,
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
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'core' and table_name = 'trust_sessions' and column_name = 'session_id'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'core' and table_name = 'trust_sessions' and column_name = 'session_hash'
  ) then
    alter table core.trust_sessions rename column session_id to session_hash;
  end if;
end $$;

do $$
declare
  rel text;
begin
  if not exists (select 1 from pg_roles where rolname = 'trust_checker') then
    raise exception 'role trust_checker is missing';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'trust_desk') then
    create role trust_desk
      login
      nosuperuser
      nocreatedb
      nocreaterole
      noinherit;
  end if;

  foreach rel in array array['trust_cases', 'trust_sessions', 'trust_cache', 'trust_cursors']
  loop
    execute format('revoke all on table core.%I from public', rel);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table core.%I from anon', rel);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on table core.%I from authenticated', rel);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on table core.%I from service_role', rel);
    end if;
    execute format('alter table core.%I enable row level security', rel);
  end loop;
end $$;

grant usage on schema core to trust_desk;

revoke all on table core.trust_sessions from trust_checker;
revoke all on table core.trust_cache from trust_desk;
revoke all on table core.trust_cursors from trust_desk;

grant select, insert, update on core.trust_cases to trust_checker;
grant select on core.trust_cases to trust_desk;
-- A previous apply may have granted UPDATE on every column. Narrow it to the
-- decision columns the desk writes: status, note, updated_at, audit.
revoke update on core.trust_cases from trust_desk;
grant update (status, note, updated_at, audit) on core.trust_cases to trust_desk;
grant select, insert, delete on core.trust_sessions to trust_desk;
grant select, insert, update, delete on core.trust_cache to trust_checker;
grant select, insert, update on core.trust_cursors to trust_checker;

-- Same staff/admin check the desk runs at startup. SECURITY DEFINER so
-- trust_desk can ask without a table grant on core.accounts.
create or replace function core.trust_reviewer_is_admin(p_reviewer uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = core, pg_temp
as $fn$
declare
  allowed boolean;
begin
  if p_reviewer is null then
    return false;
  end if;
  if to_regprocedure('core.has_role(text,uuid,text)') is not null then
    return coalesce(core.has_role('omerta', p_reviewer, 'admin'), false);
  end if;
  select is_staff into allowed
  from core.accounts
  where illicit_id = p_reviewer;
  return coalesce(allowed, false);
end
$fn$;

-- Keep the deployed review body and reject a reviewer who is not staff/admin.
create or replace function core.review_trust(
  p_illicit_id uuid,
  p_reviewer uuid,
  p_status text,
  p_note text,
  p_override numeric default null,
  p_override_reason text default null
) returns void
language plpgsql
security definer
set search_path = core, pg_temp
as $fn$
begin
  if not core.trust_reviewer_is_admin(p_reviewer) then
    raise exception 'reviewer is not staff';
  end if;
  if p_status not in ('cleared','confirmed','pending','none') then
    raise exception 'bad review status';
  end if;
  update core.trust_scores set
    review_status = p_status,
    reviewed_by = p_reviewer,
    reviewed_at = now(),
    review_note = p_note,
    override_score = p_override,
    override_reason = p_override_reason
  where illicit_id = p_illicit_id;
  perform core.audit(
    'core',
    p_reviewer,
    'trust_review:' || p_status,
    p_illicit_id,
    jsonb_build_object('override', p_override)
  );
end
$fn$;

-- EXECUTE is granted to trust_desk and taken from the public web roles
-- and the scraper. The owner keeps its existing privilege.
-- Omerta (this repo's server) and Mushrum (mushrum.ingest / trust_daily_counts)
-- do not call core.appeal_trust, so core_api loses EXECUTE on it.
-- core.review_trust stays trust_desk only.
do $$
declare
  fn regprocedure;
  role_name text;
begin
  if to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text)') is null then
    raise exception 'core.review_trust(uuid,uuid,text,text,numeric,text) is missing';
  end if;
  if to_regprocedure('core.appeal_trust(uuid,text)') is null then
    raise exception 'core.appeal_trust(uuid,text) is missing';
  end if;

  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'core'
      and p.proname in ('review_trust', 'appeal_trust', 'trust_reviewer_is_admin')
  loop
    execute format('revoke all on function %s from public', fn);
    foreach role_name in array array['anon', 'authenticated', 'service_role', 'trust_checker', 'core_api']
    loop
      if exists (select 1 from pg_roles where rolname = role_name) then
        execute format('revoke all on function %s from %I', fn, role_name);
      end if;
    end loop;
    execute format('grant execute on function %s to trust_desk', fn);
    execute format('alter function %s set search_path = core, pg_temp', fn);
  end loop;
end $$;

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

  drop policy if exists trust_checker_update_pending_cases on core.trust_cases;
  create policy trust_checker_update_pending_cases
    on core.trust_cases for update to trust_checker
    using (status = 'pending')
    with check (status = 'pending');

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_cases' and policyname = 'trust_desk_select_cases'
  ) then
    create policy trust_desk_select_cases
      on core.trust_cases for select to trust_desk using (true);
  end if;

  drop policy if exists trust_desk_update_cases on core.trust_cases;
  -- Column privileges, not this policy, block writes to score, signals, and
  -- the identity columns. The desk grant is UPDATE (status, note, updated_at, audit).
  create policy trust_desk_update_cases
    on core.trust_cases for update to trust_desk
    using (status = 'pending')
    with check (status in ('pending', 'confirmed', 'dismissed', 'disputed'));

  drop policy if exists trust_checker_select_sessions on core.trust_sessions;
  drop policy if exists trust_checker_insert_sessions on core.trust_sessions;
  drop policy if exists trust_checker_delete_sessions on core.trust_sessions;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_desk_select_sessions'
  ) then
    create policy trust_desk_select_sessions
      on core.trust_sessions for select to trust_desk using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_desk_insert_sessions'
  ) then
    create policy trust_desk_insert_sessions
      on core.trust_sessions for insert to trust_desk with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core' and tablename = 'trust_sessions' and policyname = 'trust_desk_delete_sessions'
  ) then
    create policy trust_desk_delete_sessions
      on core.trust_sessions for delete to trust_desk using (true);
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
