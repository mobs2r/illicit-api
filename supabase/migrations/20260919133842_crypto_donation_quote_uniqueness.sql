create unique index if not exists crypto_donation_intents_active_amount_idx
  on public.crypto_donation_intents (chain, expected_atomic) where status = 'pending';
