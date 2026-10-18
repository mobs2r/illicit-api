-- Donations can now be made in AVAX (Avalanche C-Chain), POL (Polygon PoS)
-- and USDC/APE (ERC-20 on Ethereum), each minting its own crypto ball. Paid
-- commerce stays on BTC/ETH/SOL, so its own tables keep the old list.
-- Safe to run on every boot: once the new check is in place nothing changes.
do $$
declare
  target text;
  old_check record;
begin
  foreach target in array array['crypto_donation_intents', 'crypto_donations', 'crypto_quote_reservations', 'crypto_settlement_claims'] loop
    if exists (
      select 1 from pg_constraint
       where conrelid = format('%I.%I', current_schema(), target)::regclass
         and conname = target || '_chain_check'
         and pg_get_constraintdef(oid) like '%avax%'
    ) then
      continue;
    end if;
    -- Drop whatever check limited chain to the old three, whatever its name.
    for old_check in
      select conname from pg_constraint
       where conrelid = format('%I.%I', current_schema(), target)::regclass
         and contype = 'c'
         and pg_get_constraintdef(oid) like '%chain%'
         and pg_get_constraintdef(oid) like '%btc%'
    loop
      execute format('alter table %I.%I drop constraint %I', current_schema(), target, old_check.conname);
    end loop;
    execute format(
      'alter table %I.%I add constraint %I check (chain in (''btc'', ''eth'', ''sol'', ''avax'', ''pol'', ''usdc'', ''ape''))',
      current_schema(),
      target, target || '_chain_check'
    );
  end loop;
end $$;
