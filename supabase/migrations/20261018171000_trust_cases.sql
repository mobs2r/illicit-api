SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Apply only via supabase migration up / db push, or
-- psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018171000_trust_cases.sql,
-- from an omerta-based checkout. Do not paste this file into the SQL editor.
--
-- trust_checker is the scraper. It writes external bans (already granted),
-- pending case rows, the fetch cache, and the rotation cursor. It cannot
-- decide a case and it cannot EXECUTE review or appeal. A new pending row
-- takes the default note and audit; the cron is not granted those columns.
-- trust_desk reads cases, updates a pending row to a decision, stores session
-- hashes, and is granted EXECUTE on core.review_trust and
-- core.trust_reviewer_is_admin. The desk does not call core.appeal_trust, so
-- this migration does not grant that function.
-- The reviewer argument is a core.accounts illicit_id. The staff check
-- resolves that account's Omerta product_account_id and calls
-- core.has_role(text, text, text) as core.has_role('omerta', account id, 'admin'),
-- the same convention as 20261018160000. has_role treats an owner row as admin.
-- is_staff is used only when that function is missing, and the fallback raises
-- a warning. A false result or a raised error is a denial.
-- Set the trust_desk password outside this file.
-- Depends on the core schema. Reads for the scraper are in
-- supabase/migrations/20261018170000_trust_enable_reads.sql.
--
-- Apply-time wrapper check. This file does not replace
-- core.appeal_trust_for_product (that body belongs to 20261018160000, when
-- present). A runtime owner check would mean forking the wrapper here. The
-- apply-time check is enough: the migration runs in one transaction, so a
-- failed assertion rolls back before any grant, revoke, or other change. If a
-- later change turns the wrapper into SECURITY INVOKER, the appeal call fails
-- closed, because EXECUTE on core.appeal_trust stays revoked from the caller
-- roles, including trust_desk. Re-applying this file repeats the check.

do $$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'core' and p.proname = 'appeal_trust_for_product'
  ) and exists (
    select 1
    from pg_proc wrapper
    join pg_namespace wn on wn.oid = wrapper.pronamespace
    join pg_proc appeal on appeal.proname = 'appeal_trust'
    join pg_namespace an on an.oid = appeal.pronamespace and an.nspname = 'core'
    where wn.nspname = 'core'
      and wrapper.proname = 'appeal_trust_for_product'
      and (
        wrapper.prosecdef is not true
        or wrapper.proowner is distinct from appeal.proowner
      )
  ) then
    raise exception 'core.appeal_trust_for_product must be security definer and owned by the same role as core.appeal_trust';
  end if;
end $$;

do $$
begin
  if to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text)') is null
     and to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text,boolean)') is null then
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

grant select on core.trust_cases to trust_checker;
-- A previous apply may have granted INSERT and UPDATE on every column.
-- The cron writes its own columns. note and audit keep their defaults so a
-- pending insert cannot seed a desk note or an audit history.
revoke insert, update on core.trust_cases from trust_checker;
grant insert (
  id, illicit_id, steam_id64, status, score, band, db_score, signals, breakdown
) on core.trust_cases to trust_checker;
grant update (
  steam_id64, score, band, db_score, signals, breakdown, updated_at
) on core.trust_cases to trust_checker;
grant select on core.trust_cases to trust_desk;
revoke update on core.trust_cases from trust_desk;
grant update (status, note, audit) on core.trust_cases to trust_desk;
grant select, insert, delete on core.trust_sessions to trust_desk;
grant select, insert, update, delete on core.trust_cache to trust_checker;
grant select, insert, update on core.trust_cursors to trust_checker;

-- Same staff/admin check the desk runs at startup. SECURITY DEFINER so
-- trust_desk can ask without a table grant on core.accounts or
-- core.product_accounts. p_reviewer is an illicit_id. has_role's second
-- argument is the Omerta product account id, not that uuid.
create or replace function core.trust_reviewer_is_admin(p_reviewer uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = core, pg_temp
as $fn$
declare
  account_id text;
  allowed boolean;
begin
  if p_reviewer is null then
    return false;
  end if;
  if to_regprocedure('core.has_role(text,text,text)') is null then
    raise warning 'core.has_role(text,text,text) is missing; trust_reviewer_is_admin is using is_staff';
    select is_staff into allowed
    from core.accounts
    where illicit_id = p_reviewer;
    return coalesce(allowed, false);
  end if;
  select pa.product_account_id into account_id
  from core.product_accounts pa
  where pa.illicit_id = p_reviewer
    and pa.product = 'omerta'
  order by pa.linked_at
  limit 1;
  if account_id is null or btrim(account_id) = '' then
    return false;
  end if;
  begin
    return coalesce(core.has_role('omerta', account_id, 'admin'), false);
  exception
    when others then
      raise warning 'core.has_role(text,text,text) failed; trust_reviewer_is_admin is denying';
      return false;
  end;
end
$fn$;

revoke all on function core.trust_reviewer_is_admin(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function core.trust_reviewer_is_admin(uuid) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function core.trust_reviewer_is_admin(uuid) from authenticated;
  end if;
end $$;

-- Same argument list as the deployed function, plus p_clear_override default
-- false so a six-argument call still works. A null override does not erase a
-- manual score. Pass p_clear_override to clear one.
create or replace function core.review_trust(
  p_illicit_id uuid,
  p_reviewer uuid,
  p_status text,
  p_note text,
  p_override numeric default null,
  p_override_reason text default null,
  p_clear_override boolean default false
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
    override_score = case
      when p_clear_override then null
      when p_override is not null then p_override
      else override_score
    end,
    override_reason = case
      when p_clear_override then null
      when p_override_reason is not null then p_override_reason
      else override_reason
    end
  where illicit_id = p_illicit_id;
  perform core.audit(
    'core',
    p_reviewer,
    'trust_review:' || p_status,
    p_illicit_id,
    jsonb_build_object(
      'override', case when p_clear_override then null else p_override end,
      'clear_override', p_clear_override
    )
  );
end
$fn$;

revoke all on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) from authenticated;
  end if;
end $$;

drop function if exists core.review_trust(uuid, uuid, text, text, numeric, text);

-- The new 7-arg function is the only review_trust. Grant it to trust_desk
-- when that role exists; a database that has not created the role yet skips
-- the grant instead of failing.
do $$
begin
  if to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text,boolean)') is null then
    raise exception 'core.review_trust(uuid,uuid,text,text,numeric,text,boolean) is missing';
  end if;
  if exists (select 1 from pg_roles where rolname = 'trust_desk') then
    grant execute on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) to trust_desk;
  end if;
end $$;

-- EXECUTE on review_trust and trust_reviewer_is_admin is granted to
-- trust_desk and taken from the public web roles, the scraper, and core_api.
-- The desk does not call appeal_trust, so that function is revoked from
-- trust_desk as well. The owner keeps its privilege.
-- Mushrum POST /v1/sharing/appeal calls core.appeal_trust_for_product, which
-- calls core.appeal_trust. The wrapper owner check already ran at the top of
-- this file. core.review_trust stays trust_desk only.
do $$
declare
  fn regprocedure;
  role_name text;
begin
  if to_regprocedure('core.review_trust(uuid,uuid,text,text,numeric,text,boolean)') is null then
    raise exception 'core.review_trust(uuid,uuid,text,text,numeric,text,boolean) is missing';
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
    if exists (select 1 from pg_roles where rolname = 'trust_desk') then
      if fn::text like 'core.review_trust(%' then
        execute 'grant execute on function core.review_trust(uuid,uuid,text,text,numeric,text,boolean) to trust_desk';
      elsif fn::text like 'core.trust_reviewer_is_admin(%' then
        execute format('grant execute on function %s to trust_desk', fn);
      else
        execute format('revoke all on function %s from trust_desk', fn);
      end if;
    end if;
    execute format('alter function %s set search_path = core, pg_temp', fn);
  end loop;
end $$;

-- The desk cannot set updated_at, and it cannot replace the audit history.
-- A before-update trigger stamps the clock and accepts only an appended audit.
create or replace function core.trust_cases_guard()
returns trigger
language plpgsql
set search_path = core, pg_temp
as $fn$
declare
  old_audit jsonb;
  old_len int;
  prefix jsonb;
begin
  new.updated_at := now();
  if tg_op <> 'UPDATE' then
    return new;
  end if;
  if new.audit is null or jsonb_typeof(new.audit) <> 'array' then
    raise exception 'audit must be a json array';
  end if;
  old_audit := coalesce(old.audit, '[]'::jsonb);
  if jsonb_typeof(old_audit) <> 'array' then
    raise exception 'audit must be a json array';
  end if;
  old_len := jsonb_array_length(old_audit);
  if jsonb_array_length(new.audit) < old_len then
    raise exception 'audit can only be appended';
  end if;
  select coalesce(
    (
      select jsonb_agg(elem order by ord)
      from jsonb_array_elements(new.audit) with ordinality as t(elem, ord)
      where ord <= old_len
    ),
    '[]'::jsonb
  ) into prefix;
  if prefix is distinct from old_audit then
    raise exception 'audit can only be appended';
  end if;
  return new;
end
$fn$;

drop trigger if exists trust_cases_guard on core.trust_cases;
create trigger trust_cases_guard
  before update on core.trust_cases
  for each row
  execute function core.trust_cases_guard();

revoke all on function core.trust_cases_guard() from public;
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function core.trust_cases_guard() from %I', role_name);
    end if;
  end loop;
end $$;
grant execute on function core.trust_cases_guard() to trust_desk, trust_checker;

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
  -- The desk may set status, note, and append audit. updated_at is trigger-owned.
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
