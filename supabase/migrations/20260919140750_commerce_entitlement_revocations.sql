-- Record deliberate access revocation separately from refund accounting.
-- A revocation never claims that funds have been returned to the customer.
create table if not exists public.commerce_entitlement_revocations (
  id uuid primary key default gen_random_uuid(),
  entitlement_id uuid not null unique references public.commerce_entitlements(id) on delete restrict,
  actor_account_id text not null references public.players(steam_id) on delete restrict,
  reason text not null check (char_length(reason) between 12 and 500),
  created_at timestamptz not null default now()
);
create index if not exists commerce_entitlement_revocations_actor_idx
  on public.commerce_entitlement_revocations(actor_account_id, created_at desc);

create or replace function public.prevent_commerce_revocation_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Commerce entitlement revocation records are append-only';
end;
$$;
drop trigger if exists commerce_revocations_append_only on public.commerce_entitlement_revocations;
create trigger commerce_revocations_append_only before update or delete on public.commerce_entitlement_revocations
  for each row execute function public.prevent_commerce_revocation_mutation();

alter table public.commerce_entitlement_revocations enable row level security;
revoke all on public.commerce_entitlement_revocations from public, anon, authenticated;
grant select, insert on public.commerce_entitlement_revocations to service_role;
