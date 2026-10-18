-- Server-only financial state. Arcade coin transactions are deliberately separate.
create table if not exists public.commerce_products (
  id text primary key,
  owner_app text not null,
  display_name text not null,
  description text not null default '',
  active boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.commerce_offers (
  id text primary key,
  product_id text not null references public.commerce_products(id) on delete restrict,
  price_cents bigint not null check (price_cents > 0),
  currency text not null default 'USD' check (currency = 'USD'),
  access_days integer not null check (access_days between 1 and 366),
  entitlement_key text not null,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists commerce_offers_product_idx on public.commerce_offers(product_id);

create table if not exists public.commerce_operator_servers (
  id uuid primary key default gen_random_uuid(),
  owner_account_id text not null references public.players(steam_id) on delete restrict,
  display_name text not null check (char_length(display_name) between 1 and 120),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists commerce_operator_servers_owner_idx on public.commerce_operator_servers(owner_account_id, created_at desc);

create table if not exists public.commerce_orders (
  id uuid primary key default gen_random_uuid(),
  account_id text not null references public.players(steam_id) on delete restrict,
  offer_id text not null references public.commerce_offers(id) on delete restrict,
  scope_type text not null check (scope_type = 'resupply_server'),
  scope_id uuid not null references public.commerce_operator_servers(id) on delete restrict,
  price_cents bigint not null check (price_cents > 0),
  currency text not null check (currency = 'USD'),
  entitlement_key text not null,
  access_days integer not null check (access_days between 1 and 366),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  status text not null default 'pending' check (status in ('pending', 'settled', 'cancelled', 'refunded')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique (account_id, idempotency_key)
);
create index if not exists commerce_orders_account_created_idx on public.commerce_orders(account_id, created_at desc);
create index if not exists commerce_orders_offer_idx on public.commerce_orders(offer_id);
create index if not exists commerce_orders_scope_idx on public.commerce_orders(scope_id, created_at desc);

create table if not exists public.commerce_payment_intents (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.commerce_orders(id) on delete restrict,
  provider text not null check (provider = 'crypto_transfer'),
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  recipient_address text not null,
  expected_atomic numeric(78,0) not null check (expected_atomic > 0),
  quoted_price_usd numeric(30,8) not null check (quoted_price_usd > 0),
  status text not null default 'pending' check (status in ('pending', 'settled', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  settled_at timestamptz
);
create index if not exists commerce_payment_intents_pending_idx on public.commerce_payment_intents(chain, expires_at) where status = 'pending';

-- Shared by donations and paid checkouts. Reserve unique exact amounts during
-- the quote window, then mark spent; quote collisions cannot steal a payment.
create table if not exists public.crypto_quote_reservations (
  id uuid primary key default gen_random_uuid(),
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  expected_atomic numeric(78,0) not null check (expected_atomic > 0),
  purpose text not null check (purpose in ('donation', 'commerce')),
  reference_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'consumed', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (purpose, reference_id)
);
create unique index if not exists crypto_quote_reservations_active_amount_idx
  on public.crypto_quote_reservations(chain, expected_atomic) where status = 'pending';
create index if not exists crypto_quote_reservations_expiry_idx
  on public.crypto_quote_reservations(expires_at) where status = 'pending';

insert into public.crypto_quote_reservations (chain, expected_atomic, purpose, reference_id, expires_at)
select i.chain, i.expected_atomic, 'donation', i.id, i.expires_at + interval '12 minutes'
  from public.crypto_donation_intents i
 where i.status = 'pending' and i.expires_at > now()
on conflict do nothing;

-- A confirmed chain transaction is globally consumable once across donation
-- rewards and paid orders, regardless of which account presents the hash.
create table if not exists public.crypto_settlement_claims (
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  transaction_id text not null,
  account_id text not null references public.players(steam_id) on delete restrict,
  purpose text not null check (purpose in ('donation', 'commerce')),
  reference_id uuid not null,
  claimed_at timestamptz not null default now(),
  primary key (chain, transaction_id),
  unique (purpose, reference_id)
);
create index if not exists crypto_settlement_claims_account_idx on public.crypto_settlement_claims(account_id, claimed_at desc);

-- Existing donation receipts predate this shared claim registry. Reserve them
-- now so no historic reward transaction can also purchase a license.
insert into public.crypto_settlement_claims (chain, transaction_id, account_id, purpose, reference_id, claimed_at)
select d.chain, d.transaction_id, d.account_id, 'donation', d.intent_id, d.verified_at
  from public.crypto_donations d
on conflict do nothing;

create table if not exists public.commerce_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.commerce_orders(id) on delete restrict,
  intent_id uuid not null unique references public.commerce_payment_intents(id) on delete restrict,
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  transaction_id text not null,
  amount_atomic numeric(78,0) not null check (amount_atomic > 0),
  usd_value_cents bigint not null check (usd_value_cents > 0),
  confirmations integer not null check (confirmations >= 0),
  verified_at timestamptz not null default now(),
  unique (chain, transaction_id)
);

create table if not exists public.commerce_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.commerce_orders(id) on delete restrict,
  payment_id uuid references public.commerce_payments(id) on delete restrict,
  debit_account text not null,
  credit_account text not null,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null check (currency = 'USD'),
  causation_key text not null unique,
  actor_account_id text references public.players(steam_id) on delete restrict,
  created_at timestamptz not null default now(),
  check (debit_account <> credit_account)
);
create index if not exists commerce_ledger_entries_order_idx on public.commerce_ledger_entries(order_id, created_at);
create index if not exists commerce_ledger_entries_payment_idx on public.commerce_ledger_entries(payment_id);
create index if not exists commerce_ledger_entries_actor_idx on public.commerce_ledger_entries(actor_account_id);

create table if not exists public.commerce_entitlements (
  id uuid primary key default gen_random_uuid(),
  account_id text not null references public.players(steam_id) on delete restrict,
  scope_type text not null check (scope_type = 'resupply_server'),
  scope_id uuid not null references public.commerce_operator_servers(id) on delete restrict,
  entitlement_key text not null,
  source_order_id uuid not null unique references public.commerce_orders(id) on delete restrict,
  valid_from timestamptz not null,
  valid_until timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (valid_until > valid_from)
);
create index if not exists commerce_entitlements_lookup_idx
  on public.commerce_entitlements(scope_id, entitlement_key, valid_until desc) where revoked_at is null;
create index if not exists commerce_entitlements_account_idx on public.commerce_entitlements(account_id, created_at desc);

create table if not exists public.commerce_event_outbox (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  event_version integer not null default 1 check (event_version > 0),
  aggregate_id uuid not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index if not exists commerce_event_outbox_pending_idx
  on public.commerce_event_outbox(created_at) where published_at is null;

create or replace function public.prevent_commerce_ledger_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Commerce ledger entries are append-only';
end;
$$;
drop trigger if exists commerce_ledger_append_only on public.commerce_ledger_entries;
create trigger commerce_ledger_append_only before update or delete on public.commerce_ledger_entries
  for each row execute function public.prevent_commerce_ledger_mutation();

insert into public.commerce_products(id, owner_app, display_name, description, active)
values ('resupply.operator.pro', 'resupply', 'Resupply Locker Operator Pro', '30 days of premium server capability', false)
on conflict (id) do nothing;
insert into public.commerce_offers(id, product_id, price_cents, currency, access_days, entitlement_key, active)
values ('resupply.operator.pro.30d.usd', 'resupply.operator.pro', 500, 'USD', 30, 'resupply.server.pro', false)
on conflict (id) do nothing;

alter table public.commerce_products enable row level security;
alter table public.commerce_offers enable row level security;
alter table public.commerce_operator_servers enable row level security;
alter table public.commerce_orders enable row level security;
alter table public.commerce_payment_intents enable row level security;
alter table public.crypto_quote_reservations enable row level security;
alter table public.crypto_settlement_claims enable row level security;
alter table public.commerce_payments enable row level security;
alter table public.commerce_ledger_entries enable row level security;
alter table public.commerce_entitlements enable row level security;
alter table public.commerce_event_outbox enable row level security;

revoke all on public.commerce_products, public.commerce_offers, public.commerce_operator_servers,
  public.commerce_orders, public.commerce_payment_intents, public.crypto_quote_reservations,
  public.crypto_settlement_claims, public.commerce_payments, public.commerce_ledger_entries,
  public.commerce_entitlements, public.commerce_event_outbox from public, anon, authenticated;
grant select, insert, update, delete on public.commerce_products, public.commerce_offers,
  public.commerce_operator_servers, public.commerce_orders, public.commerce_payment_intents,
  public.crypto_quote_reservations, public.crypto_settlement_claims, public.commerce_payments,
  public.commerce_entitlements, public.commerce_event_outbox to service_role;
grant select, insert on public.commerce_ledger_entries to service_role;
