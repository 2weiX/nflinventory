-- RLS isolation test (issue #48 item #2). Runs entirely inside one transaction that is ROLLED BACK:
-- it creates two throwaway users, acts as each through the `authenticated` role with the JWT claim GUCs
-- (as PostgREST does), and asserts user B can neither see nor write user A's rows.
-- Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql   (prints NOTICE "RLS ok"; any failure raises)
-- Never commits: it is safe against the real project, but still prefer a branch/local database.

begin;

insert into auth.users (id, instance_id, aud, role, email)
values ('aaaaaaaa-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-a@test.invalid'),
       ('bbbbbbbb-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-b@test.invalid');

set local role authenticated;

-- user A creates a card, a sale and a value row
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-00000000000a', true);
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-00000000000a"}', true);
insert into public.cards (id, card_number, player_names, user_id)
values ('cccccccc-0000-4000-8000-0000000000c1', '1', 'RLS Test A', 'aaaaaaaa-0000-4000-8000-00000000000a');
insert into public.sales (card_id, channel, price_cents, user_id)
values ('cccccccc-0000-4000-8000-0000000000c1', 'other', 100, 'aaaaaaaa-0000-4000-8000-00000000000a');
insert into public.card_values (card_id, value_cents, source, user_id)
values ('cccccccc-0000-4000-8000-0000000000c1', 100, 'rls-test', 'aaaaaaaa-0000-4000-8000-00000000000a');

do $$ begin
  assert (select count(*) from public.cards where id = 'cccccccc-0000-4000-8000-0000000000c1') = 1, 'A sees own card';
end $$;

-- user B sees nothing of A's
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-4000-8000-00000000000b', true);
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-00000000000b"}', true);

do $$
declare n int;
begin
  assert (select count(*) from public.cards where id = 'cccccccc-0000-4000-8000-0000000000c1') = 0, 'B must not see A''s card';
  assert (select count(*) from public.sales) = 0, 'B must not see A''s sales';
  assert (select count(*) from public.card_values) = 0, 'B must not see A''s value history';
  assert (select count(*) from public.card_profit) = 0, 'B must not see A''s profit rows';

  update public.cards set notes = 'hijacked' where id = 'cccccccc-0000-4000-8000-0000000000c1';
  get diagnostics n = row_count;
  assert n = 0, 'B must not update A''s card';
  delete from public.cards where id = 'cccccccc-0000-4000-8000-0000000000c1';
  get diagnostics n = row_count;
  assert n = 0, 'B must not delete A''s card';

  begin
    insert into public.cards (card_number, player_names, user_id) values ('2', 'forged', 'aaaaaaaa-0000-4000-8000-00000000000a');
    raise exception 'B inserted a card owned by A';
  exception when insufficient_privilege then
    null; -- RLS WITH CHECK rejected the cross-user insert, as it should
  end;
end $$;

-- #11: user_id defaults to the claim expression (no auth.uid()), and with no claim an insert fails closed
set local role authenticated;
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-4000-8000-00000000000b', true);
insert into public.cards (id, card_number, player_names) values ('cccccccc-0000-4000-8000-0000000000c2', '3', 'default owner');
do $$ begin
  assert (select user_id from public.cards where id = 'cccccccc-0000-4000-8000-0000000000c2') = 'bbbbbbbb-0000-4000-8000-00000000000b', 'user_id defaults to the caller';
end $$;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
do $$ begin
  begin
    insert into public.cards (card_number, player_names) values ('4', 'no claim');
    raise exception 'an insert with no claim must fail';
  exception when not_null_violation or insufficient_privilege then
    null;
  end;
end $$;

reset role;
do $$ begin
  assert (select notes from public.cards where id = 'cccccccc-0000-4000-8000-0000000000c1') is distinct from 'hijacked', 'A''s card is untouched';
  raise notice 'RLS ok';
end $$;

rollback;
