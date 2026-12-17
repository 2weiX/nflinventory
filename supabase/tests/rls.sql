-- RLS test: who may see and write what. Runs inside one transaction that is ROLLED BACK, so it leaves nothing behind,
-- but it still needs a database that has migrations 0001-0016 applied and Supabase's roles (anon, authenticated) and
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
insert into public.lots (id, user_id, title, price_cents) values
  ('b2222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'lot', 100),
  ('a2222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'lot of A', 100);
insert into public.lot_cards (lot_id, card_id, user_id) values
  ('b2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ('a2222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
-- 0016 boards: one board with one spot, one request and one bought spot per user
insert into public.boards (id, user_id, break_id, seller, product, boxes, mechanic, currency, priced_at) values
  ('b5555555-5555-4555-8555-555555555555', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'rls-break-b', 's', 'p', 1, 'list', 'EUR', now()),
  ('a5555555-5555-4555-8555-555555555555', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rls-break-a', 's', 'p', 1, 'list', 'EUR', now());
insert into public.board_spots (board_id, idx, user_id, name, kind) values
  ('b5555555-5555-4555-8555-555555555555', 0, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'spot of B', 'team'),
  ('a5555555-5555-4555-8555-555555555555', 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'spot of A', 'team');
insert into public.board_requests (user_id, break_id) values
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'rls-req-b'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rls-req-a');
insert into public.board_buys (board_id, spot_idx, user_id, price_cents) values
  ('b5555555-5555-4555-8555-555555555555', 0, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 100),
  ('a5555555-5555-4555-8555-555555555555', 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 100);
-- 0013: an alert per user plus one with NO owner (visible to every signed-in user BY DESIGN), and an OAuth state per user
insert into public.ebay_alerts (user_id, kind, message) values
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'test', 'alert of B'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'test', 'alert of A'),
  (null, 'test', 'alert without an owner');
insert into public.ebay_oauth_states (state_hash, browser_hash, user_id, expires_at) values
  ('rls-state-b', 'x', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', now() + interval '1 hour'),
  ('rls-state-a', 'x', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', now() + interval '1 hour');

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
  foreach t in array array['cards','sales','listings','card_values','ebay_comps_cache','import_batches','checklist_cache','ebay_tokens','lots',
                  'lot_cards','boards','board_spots','board_requests','board_buys','ebay_alerts','ebay_oauth_states'] loop
    execute format('select count(*) from public.%I where user_id = %L', t, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') into n;
    if n <> 0 then raise exception 'RLS FAIL: A can read % of B''s rows in %', n, t; end if;
  end loop;
  select count(*) into n from public.cards;
  if n <> 1 then raise exception 'RLS FAIL: A should see exactly their own 1 card, sees %', n; end if;
  select count(*) into n from public.card_profit;
  if n <> 0 then raise exception 'RLS FAIL: the card_profit view leaks % of B''s sales to A', n; end if;
  select coalesce(sum(count), 0) into n from public.card_rollup;
  if n <> 1 then raise exception 'RLS FAIL: card_rollup should show A only 1 card, shows %', n; end if;

  -- ... and sees their own rows in the new tables (isolation, not a blackout). ebay_alerts: own + the ownerless one, by design.
  -- ebay_oauth_states has a deny-all policy: not even A's own state is visible.
  foreach t in array array['lots','lot_cards','boards','board_spots','board_requests','board_buys'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 1 then raise exception 'RLS FAIL: A should see exactly their own 1 row in %, sees %', t, n; end if;
  end loop;
  select count(*) into n from public.ebay_alerts;
  if n <> 2 then raise exception 'RLS FAIL: A should see their own alert plus the ownerless one (2), sees %', n; end if;
  select count(*) into n from public.ebay_alerts where user_id is null;
  if n <> 1 then raise exception 'RLS FAIL: the ownerless alert must be visible to A, sees %', n; end if;
  select count(*) into n from public.ebay_oauth_states;
  if n <> 0 then raise exception 'RLS FAIL: A can read % ebay_oauth_states rows (even their own must be hidden)', n; end if;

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

-- the 0011/0013/0016 tables: writes
do $$ begin
  -- boards and board_spots are select-only for users: no insert, update or delete, not even on their own rows
  begin
    insert into public.boards (break_id, seller, product, boxes, mechanic, currency, priced_at) values ('rls-new', 's', 'p', 1, 'list', 'EUR', now());
    raise exception 'RLS FAIL: A inserted a board (boards are written by the ingest endpoint only)';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.board_spots (board_id, idx, name, kind) values ('a5555555-5555-4555-8555-555555555555', 1, 'x', 'team');
    raise exception 'RLS FAIL: A inserted a board spot';
  exception when insufficient_privilege then null; end;
  update public.boards set seller = 'hacked' where id = 'a5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A updated their own board (select-only)'; end if;
  delete from public.boards where id = 'a5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A deleted their own board (select-only)'; end if;
  update public.board_spots set name = 'hacked' where board_id = 'a5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A updated their own board spot (select-only)'; end if;
  delete from public.board_spots where board_id = 'a5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A deleted their own board spot (select-only)'; end if;

  -- board_requests / board_buys / lots / lot_cards: own rows are writable, B's are not
  insert into public.board_requests (break_id) values ('rls-req-a2');
  begin
    insert into public.board_requests (user_id, break_id) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'forged');
    raise exception 'RLS FAIL: A inserted a board request owned by B';
  exception when insufficient_privilege then null; end;
  update public.board_requests set status = 'failed' where break_id = 'rls-req-b';
  if found then raise exception 'RLS FAIL: A updated B''s board request'; end if;
  delete from public.board_requests where break_id = 'rls-req-b';
  if found then raise exception 'RLS FAIL: A deleted B''s board request'; end if;
  begin
    insert into public.board_buys (board_id, spot_idx, user_id, price_cents) values ('b5555555-5555-4555-8555-555555555555', 5, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 1);
    raise exception 'RLS FAIL: A inserted a board buy owned by B';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.board_buys (board_id, spot_idx, price_cents) values ('b5555555-5555-4555-8555-555555555555', 5, 1);
    raise exception 'RLS FAIL: A bought a spot on B''s board (composite FK board_id + user_id)';
  exception when foreign_key_violation then null; end;
  insert into public.board_buys (board_id, spot_idx, price_cents) values ('a5555555-5555-4555-8555-555555555555', 5, 1);
  update public.board_buys set price_cents = 1 where board_id = 'b5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A updated B''s board buy'; end if;
  delete from public.board_buys where board_id = 'b5555555-5555-4555-8555-555555555555';
  if found then raise exception 'RLS FAIL: A deleted B''s board buy'; end if;
  update public.lots set title = 'hacked' where id = 'b2222222-2222-4222-8222-222222222222';
  if found then raise exception 'RLS FAIL: A updated B''s lot'; end if;
  delete from public.lot_cards where lot_id = 'b2222222-2222-4222-8222-222222222222';
  if found then raise exception 'RLS FAIL: A deleted B''s lot member'; end if;
  begin
    insert into public.lot_cards (lot_id, card_id) values ('b2222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111');
    raise exception 'RLS FAIL: A attached their card to B''s lot (composite FK lot_id + user_id)';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.lot_cards (lot_id, card_id, user_id) values ('a2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'RLS FAIL: A inserted a lot member owned by B';
  exception when insufficient_privilege then null; end;

  -- ebay_alerts: A may resolve their own and the ownerless alert, never B's; nobody inserts or deletes through the client
  update public.ebay_alerts set resolved_at = now() where message = 'alert of A';
  if not found then raise exception 'RLS FAIL: A cannot resolve their own alert'; end if;
  update public.ebay_alerts set resolved_at = now() where message = 'alert without an owner';
  if not found then raise exception 'RLS FAIL: A cannot resolve the ownerless alert'; end if;
  update public.ebay_alerts set resolved_at = now() where message = 'alert of B';
  if found then raise exception 'RLS FAIL: A resolved B''s alert'; end if;
  begin
    update public.ebay_alerts set user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' where message = 'alert of A';
    raise exception 'RLS FAIL: A handed an alert over to B';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.ebay_alerts (kind, message) values ('test', 'forged');
    raise exception 'RLS FAIL: A inserted an alert (no insert policy)';
  exception when insufficient_privilege then null; end;
  delete from public.ebay_alerts where message = 'alert of A';
  if found then raise exception 'RLS FAIL: A deleted an alert (no delete policy)'; end if;

  -- ebay_oauth_states: no client access at all
  begin
    insert into public.ebay_oauth_states (state_hash, browser_hash, expires_at) values ('rls-forged', 'x', now());
    raise exception 'RLS FAIL: A inserted an OAuth state';
  exception when insufficient_privilege then null; end;
  update public.ebay_oauth_states set ret = '/x' where state_hash in ('rls-state-a', 'rls-state-b');
  if found then raise exception 'RLS FAIL: A updated an OAuth state'; end if;
  delete from public.ebay_oauth_states where state_hash in ('rls-state-a', 'rls-state-b');
  if found then raise exception 'RLS FAIL: A deleted an OAuth state'; end if;
end $$;

-- with no claim at all nothing is visible or writable (fails closed)
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
do $$ declare n int; begin
  select count(*) into n from public.cards;
  if n <> 0 then raise exception 'RLS FAIL: without a claim % cards are visible', n; end if;
  select count(*) into n from public.boards;
  if n <> 0 then raise exception 'RLS FAIL: without a claim % boards are visible', n; end if;
  -- the ownerless alert is the one deliberate exception, but only for a signed-in caller; with no claim A's own is gone too
  select count(*) into n from public.ebay_alerts where user_id is not null;
  if n <> 0 then raise exception 'RLS FAIL: without a claim % owned alerts are visible', n; end if;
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
