-- The append-only trigger needs no schema lookup; fix its search path so
-- future objects created by another role cannot shadow anything it uses.
alter function public.prevent_commerce_ledger_mutation() set search_path = '';
