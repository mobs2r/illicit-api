create table if not exists public.crypto_donation_intents (
  id uuid primary key default gen_random_uuid(),
  account_id text not null references public.players(steam_id) on delete cascade,
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  recipient_address text not null,
  intended_usd numeric(20,2) not null check (intended_usd >= 2),
  quoted_price_usd numeric(30,8) not null check (quoted_price_usd > 0),
  expected_atomic numeric(78,0) not null check (expected_atomic > 0),
  status text not null default 'pending' check (status in ('pending', 'claimed', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index if not exists crypto_donation_intents_account_created_idx
  on public.crypto_donation_intents (account_id, created_at desc);
create unique index if not exists crypto_donation_intents_active_amount_idx
  on public.crypto_donation_intents (chain, expected_atomic) where status = 'pending';

create table if not exists public.crypto_donations (
  id uuid primary key default gen_random_uuid(),
  intent_id uuid not null unique references public.crypto_donation_intents(id) on delete restrict,
  account_id text not null references public.players(steam_id) on delete restrict,
  chain text not null check (chain in ('btc', 'eth', 'sol')),
  transaction_id text not null,
  recipient_address text not null,
  sender_address text,
  amount_atomic numeric(78,0) not null check (amount_atomic > 0),
  amount_native numeric(40,18) not null check (amount_native > 0),
  price_usd numeric(30,8) not null check (price_usd > 0),
  usd_value numeric(20,6) not null check (usd_value >= 2),
  confirmations integer not null default 0 check (confirmations >= 0),
  reward_item_id text not null,
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (chain, transaction_id)
);

create index if not exists crypto_donations_account_verified_idx
  on public.crypto_donations (account_id, verified_at desc);

alter table public.crypto_donation_intents enable row level security;
alter table public.crypto_donations enable row level security;
revoke all on table public.crypto_donation_intents from anon, authenticated;
revoke all on table public.crypto_donations from anon, authenticated;
grant select, insert, update, delete on table public.crypto_donation_intents to service_role;
grant select, insert, update, delete on table public.crypto_donations to service_role;
