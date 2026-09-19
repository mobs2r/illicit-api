-- Schema-only settlement test. It does not verify a real blockchain payment.
-- Every insert is rolled back. Requires one existing, non-deleted account.
begin;
do $$
declare
  v_account text;
  v_server uuid;
  v_order uuid;
  v_intent uuid;
  v_payment uuid;
  v_entitlement uuid;
  v_tx text := '0x' || md5(random()::text) || md5(clock_timestamp()::text);
begin
  select steam_id into v_account from public.players where deleted_at is null limit 1;
  if v_account is null then raise exception 'No account available for rolled-back smoke test'; end if;
  insert into public.commerce_operator_servers(owner_account_id, display_name, token_hash)
  values (v_account, 'COMMERCE_SMOKE_ROLLBACK', md5(v_tx)) returning id into v_server;
  insert into public.commerce_orders(account_id, offer_id, scope_type, scope_id, price_cents, currency, entitlement_key, access_days, idempotency_key, status, settled_at)
  values (v_account, 'resupply.operator.pro.30d.usd', 'resupply_server', v_server, 500, 'USD', 'resupply.server.pro', 30, 'smoke_' || gen_random_uuid(), 'settled', now())
  returning id into v_order;
  insert into public.commerce_payment_intents(order_id, provider, chain, recipient_address, expected_atomic, quoted_price_usd, status, expires_at, settled_at)
  values (v_order, 'crypto_transfer', 'eth', '0x0000000000000000000000000000000000000001', 2000000000000000, 2500, 'settled', now() + interval '30 minutes', now())
  returning id into v_intent;
  insert into public.crypto_settlement_claims(chain, transaction_id, account_id, purpose, reference_id)
  values ('eth', v_tx, v_account, 'commerce', v_intent);
  insert into public.commerce_payments(order_id, intent_id, chain, transaction_id, amount_atomic, usd_value_cents, confirmations)
  values (v_order, v_intent, 'eth', v_tx, 2000000000000000, 500, 12) returning id into v_payment;
  insert into public.commerce_ledger_entries(order_id, payment_id, debit_account, credit_account, amount_cents, currency, causation_key, actor_account_id)
  values (v_order, v_payment, 'crypto_receivable', 'deferred_revenue', 500, 'USD', 'smoke:' || v_order, v_account);
  insert into public.commerce_entitlements(account_id, scope_type, scope_id, entitlement_key, source_order_id, valid_from, valid_until)
  values (v_account, 'resupply_server', v_server, 'resupply.server.pro', v_order, now(), now() + interval '30 days')
  returning id into v_entitlement;
  if not exists (
    select 1 from public.commerce_orders o
    join public.commerce_payments p on p.order_id = o.id
    join public.commerce_ledger_entries l on l.order_id = o.id and l.payment_id = p.id
    join public.commerce_entitlements e on e.source_order_id = o.id
    join public.crypto_settlement_claims c on c.reference_id = v_intent and c.transaction_id = p.transaction_id
    where o.id = v_order and o.status = 'settled' and e.id = v_entitlement
      and l.amount_cents = o.price_cents and e.valid_until > now()
  ) then raise exception 'Commerce records did not reconcile inside smoke transaction'; end if;
end $$;
rollback;
select (select count(*) from public.commerce_operator_servers where display_name = 'COMMERCE_SMOKE_ROLLBACK') as persisted_smoke_servers;
