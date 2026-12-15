-- RLS test: who may see and write what. Runs inside one transaction that is ROLLED BACK, so it leaves nothing behind,
-- but it still needs a database that has migrations 0001-0013 applied and Supabase's roles (anon, authenticated) and
-- auth.users. Never point it at a database whose users you care about unless you trust the rollback - read
-- supabase/tests/README.md. Any failed assertion raises, so `psql -v ON_ERROR_STOP=1` exits non-zero.
--   psql "$RLS_TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
begin;

-- two throwaway users and one card each, created as the table owner (RLS does not apply to it)
insert into auth.users (id, email) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rls-a@test.invalid'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'rls-b@test.invalid');
insert into public.cards (id, user_id, card_number, player_names) values
  ('a1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '1', 'Card Of A'),
  ('b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '1', 'Card Of B'),
  ('b4444444-4444-4444-8444-444444444444', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '4', 'Second Card Of B');
insert into public.sales (card_id, user_id, channel, price_cents) values
  ('b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'ebay', 1000);
insert into public.listings (card_id, user_id, status) values ('b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'ended');
insert into public.card_values (card_id, user_id, value_cents, source) values ('b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 500, 'test');
insert into public.ebay_comps_cache (card_id, user_id, query) values ('b4444444-4444-4444-8444-444444444444', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'q');
insert into public.import_batches (user_id, file_name) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b.csv');
insert into public.checklist_cache (user_id, set_key, set_label, card_no, player_names) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'k', '2026 Topps', '1', 'P');
insert into public.ebay_tokens (user_id, refresh_token_enc) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'x');
insert into public.lots (id, user_id, title, price_cents) values ('b2222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'lot', 100);

-- every table that carries a user_id must have row level security switched on (a forgotten ENABLE is a data leak)
do $$ declare t text; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
           where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity loop
    raise exception 'RLS FAIL: public.% has a user_id but row level security is off', t;
  end loop;
end $$;

-- now act as user A: the authenticated role, the claim set the way PostgREST sets it (transaction-local)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

do $$ declare n int; t text; begin
  -- A sees none of B's rows in any table
  foreach t in array array['cards','sales','listings','card_values','ebay_comps_cache','import_batches','checklist_cache','ebay_tokens','lots'] loop
    execute format('select count(*) from public.%I where user_id = %L', t, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') into n;
    if n <> 0 then raise exception 'RLS FAIL: A can read % of B''s rows in %', n, t; end if;
  end loop;
  select count(*) into n from public.cards;
  if n <> 1 then raise exception 'RLS FAIL: A should see exactly their own 1 card, sees %', n; end if;
  select count(*) into n from public.card_profit;
  if n <> 0 then raise exception 'RLS FAIL: the card_profit view leaks % of B''s sales to A', n; end if;
  select coalesce(sum(count), 0) into n from public.card_rollup;
  if n <> 1 then raise exception 'RLS FAIL: card_rollup should show A only 1 card, shows %', n; end if;

  -- the user_id default is the caller: no explicit user_id needed, and it is A
  insert into public.cards (card_number, player_names) values ('2', 'A defaults') returning user_id into strict t;
  if t <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' then raise exception 'RLS FAIL: user_id default is %, not the claim', t; end if;
end $$;

do $$ begin
  -- A cannot write as B ...
  begin
    insert into public.cards (user_id, card_number, player_names) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '9', 'forged');
    raise exception 'RLS FAIL: A inserted a card owned by B';
  exception when insufficient_privilege then null; end;
  -- ... nor touch B's rows
  update public.cards set notes = 'hacked' where id = 'b1111111-1111-4111-8111-111111111111';
  if found then raise exception 'RLS FAIL: A updated B''s card'; end if;
  delete from public.cards where id = 'b1111111-1111-4111-8111-111111111111';
  if found then raise exception 'RLS FAIL: A deleted B''s card'; end if;
  -- ... nor hand a card over to B
  begin
    update public.cards set user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' where card_number = '2';
    raise exception 'RLS FAIL: A reassigned their card to B';
  exception when insufficient_privilege then null; end;
end $$;

-- cross-user attachment: A's own rows may not point at B's card (composite FK card_id + user_id)
do $$ declare tbl text; begin
  foreach tbl in array array['sales','listings','card_values','ebay_comps_cache'] loop
    begin
      if tbl = 'sales' then insert into public.sales (card_id, channel, price_cents) values ('b1111111-1111-4111-8111-111111111111', 'ebay', 1);
      elsif tbl = 'listings' then insert into public.listings (card_id) values ('b1111111-1111-4111-8111-111111111111');
      elsif tbl = 'card_values' then insert into public.card_values (card_id, value_cents, source) values ('b1111111-1111-4111-8111-111111111111', 1, 't');
      else insert into public.ebay_comps_cache (card_id, query) values ('b1111111-1111-4111-8111-111111111111', 'q');
      end if;
      raise exception 'RLS FAIL: A attached a row in % to B''s card', tbl;
    exception when foreign_key_violation then null; end;
  end loop;
  -- and the same writes against A's own card work
  insert into public.sales (card_id, channel, price_cents) values ('a1111111-1111-4111-8111-111111111111', 'ebay', 1);
  insert into public.listings (card_id) values ('a1111111-1111-4111-8111-111111111111');
  -- one live eBay draft per card
  begin
    insert into public.listings (card_id) values ('a1111111-1111-4111-8111-111111111111');
    raise exception 'GUARD FAIL: a second eBay draft for one card was accepted';
  exception when unique_violation then null; end;
end $$;

-- with no claim at all nothing is visible or writable (fails closed)
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$ declare n int; begin
  select count(*) into n from public.cards;
  if n <> 0 then raise exception 'RLS FAIL: without a claim % cards are visible', n; end if;
  begin
    insert into public.cards (card_number, player_names) values ('3', 'anon');
    raise exception 'RLS FAIL: an insert without any claim was accepted';
  exception when insufficient_privilege or not_null_violation then null; end;
end $$;

-- unverified lifecycle (back as the owner role: it is a trigger, independent of who writes)
reset role;
insert into public.cards (id, user_id, card_number, player_names, set_name, unverified) values
  ('a3333333-3333-4333-8333-333333333333', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '5', 'Unknown (unverified)', null, true);
do $$ declare u boolean; begin
  update public.cards set notes = 'just a note' where id = 'a3333333-3333-4333-8333-333333333333';
  select unverified into u from public.cards where id = 'a3333333-3333-4333-8333-333333333333';
  if not u then raise exception 'LIFECYCLE FAIL: a note cleared unverified'; end if;
  update public.cards set player_names = 'Real Player' where id = 'a3333333-3333-4333-8333-333333333333';
  select unverified into u from public.cards where id = 'a3333333-3333-4333-8333-333333333333';
  if not u then raise exception 'LIFECYCLE FAIL: an incomplete identity (no set) cleared unverified'; end if;
  update public.cards set set_name = '2026 Topps Flagship' where id = 'a3333333-3333-4333-8333-333333333333';
  select unverified into u from public.cards where id = 'a3333333-3333-4333-8333-333333333333';
  if u then raise exception 'LIFECYCLE FAIL: a complete hand-made identity did not clear unverified'; end if;
  update public.cards set player_names = 'Other Name' where id = 'a3333333-3333-4333-8333-333333333333';
  select unverified into u from public.cards where id = 'a3333333-3333-4333-8333-333333333333';
  if u then raise exception 'LIFECYCLE FAIL: an edit set unverified again'; end if;
end $$;

rollback;
