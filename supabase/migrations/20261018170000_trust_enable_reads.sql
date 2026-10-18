SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Apply only via supabase migration up / db push, or
-- psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261018170000_trust_enable_reads.sql,
-- from an omerta-based checkout. Do not paste this file into the SQL editor.
--
-- Opens the scraper's existing reads. Does not grant EXECUTE on any function.
-- trust_checker already has GRANT SELECT on core.external_ids and
-- core.ban_sources, and RLS is enabled with no policy, so those selects
-- currently return no rows. The policies below open only that existing read.
-- Desk cases, sessions, and review grants are in
-- supabase/migrations/20261018171000_trust_cases.sql.
--
-- The inserts add source rows the checker is allowed to record against.
-- Existing steam_api / steamhistory / internal rows are left untouched.
-- CommunityBanList is inserted disabled. Excluded sites are not inserted.
-- Inserts run only when ban_sources.kind already allows other and sourcebans.

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'core'
      and tablename = 'external_ids'
      and policyname = 'trust_checker_select_external_ids'
  ) then
    create policy trust_checker_select_external_ids
      on core.external_ids
      for select
      to trust_checker
      using (kind = 'steam');
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'core'
      and tablename = 'ban_sources'
      and policyname = 'trust_checker_select_ban_sources'
  ) then
    create policy trust_checker_select_ban_sources
      on core.ban_sources
      for select
      to trust_checker
      using (true);
  end if;
end $$;

do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def
  from pg_constraint
  where conname = 'ban_sources_kind_check'
    and conrelid = 'core.ban_sources'::regclass;
  if def is null
     or def !~ '''other'''
     or def !~ '''sourcebans''' then
    raise exception 'ban_sources.kind must allow other and sourcebans before source rows are inserted';
  end if;
end $$;

insert into core.ban_sources (source_key, kind, display_name, base_url, reliability, enabled)
values
  ('gokz', 'other', 'GOKZ GlobalAPI', 'https://kztimerglobal.com', 0.90, true),
  ('communitybanlist', 'other', 'CommunityBanList', 'https://communitybanlist.com', 0.50, false),
  ('sb_houseofclimb', 'sourcebans', 'house of climb', 'https://bans.houseofclimb.com', 0.60, true),
  ('sb_snksrv', 'sourcebans', 'snk', 'https://bans.snksrv.com', 0.60, true),
  ('sb_blackwonder', 'sourcebans', 'blackwonder', 'https://bans.blackwonder.tf', 0.60, true),
  ('sb_panda', 'sourcebans', 'panda community', 'https://bans.panda-community.com', 0.60, true),
  ('sb_loos', 'sourcebans', 'loos community', 'https://sb.looscommunity.com', 0.60, true),
  ('sb_gmodgaming', 'sourcebans', 'gmod gaming', 'https://bans.gmodgaming.com', 0.60, true)
on conflict (source_key) do nothing;
