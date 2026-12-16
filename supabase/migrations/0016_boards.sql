-- 0016_boards.sql: S16, Whatnot board prices pushed by the harness. Additive only: four new tables, one function.
--
-- boards / board_spots are written ONLY by the ingest endpoint (secret key, server-side, through ingest_boards below);
-- the owner can read them and nothing else. board_requests (pasted links) and board_buys (spots the owner bought)
-- are the owner's own rows. Money is integer cents, the currency is per board, no conversion.

create table public.boards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default public.request_user_id() references auth.users(id) on delete cascade,
  break_id text not null,
  url text,
  seller text not null,
  title text,
  product text not null,
  box_kind text,
  boxes integer not null check (boxes > 0),
  mechanic text not null check (mechanic in ('auction', 'list', 'rtb', 'rtb-div')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  starts_at timestamptz,
  sold_out boolean not null default false,
  box_cost_cents integer check (box_cost_cents >= 0),
  model text,
  priced_at timestamptz not null,
  status text,                          -- Whatnot's board status: scheduled | live | completed | cancelled | ...
  volatile boolean not null default false, -- priced while live: asks still move, staleness is minutes
  classification text check (classification in ('hand-veto', 'category-inherited')),
  discount numeric(4, 3) not null default 0 check (discount >= 0 and discount < 1), -- the seller's standing discount (0.20)
  last_ingested_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, break_id),
  constraint boards_id_user_key unique (id, user_id)
);
create index boards_user_start_idx on public.boards (user_id, starts_at desc);

-- A spot is keyed by its INDEX in the board, never by name (two "Las Vegas Raiders" spots can exist).
create table public.board_spots (
  board_id uuid not null,
  idx integer not null check (idx >= 0),
  user_id uuid not null default public.request_user_id() references auth.users(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('team', 'team-player', 'team-others', 'multi-team', 'blank', 'division')),
  product text,                         -- per-spot override on mixed-product boards
  ask_cents integer check (ask_cents >= 0),
  sold_cents integer check (sold_cents >= 0),
  room_cents integer check (room_cents >= 0),
  room_n integer check (room_n >= 0),
  card_cents integer check (card_cents >= 0),
  card_coverage numeric(4, 3) check (card_coverage >= 0 and card_coverage <= 1),
  max_bid_cents integer check (max_bid_cents >= 0),
  primary key (board_id, idx),
  foreign key (board_id, user_id) references public.boards (id, user_id) on delete cascade
);

create table public.board_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default public.request_user_id() references auth.users(id) on delete cascade,
  break_id text not null,
  url text,
  status text not null default 'waiting' check (status in ('waiting', 'priced', 'failed')),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, break_id)
);

-- "I bought this spot". Separate from board_spots so a re-ingest (which replaces the spots) never loses it.
create table public.board_buys (
  board_id uuid not null,
  spot_idx integer not null check (spot_idx >= 0),
  user_id uuid not null default public.request_user_id() references auth.users(id) on delete cascade,
  price_cents integer not null check (price_cents >= 0),
  bought_at timestamptz not null default now(),
  refund_confirmed boolean not null default false, -- a bought spot on a cancelled board counts for profit only once the money is back
  primary key (board_id, spot_idx),
  foreign key (board_id, user_id) references public.boards (id, user_id) on delete cascade
);

alter table public.boards enable row level security;
alter table public.board_spots enable row level security;
alter table public.board_requests enable row level security;
alter table public.board_buys enable row level security;

-- the owner reads priced boards; there is deliberately NO insert/update/delete policy: only the server's secret key writes them
create policy "own rows" on public.boards for select to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));
create policy "own rows" on public.board_spots for select to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));
create policy "own rows" on public.board_requests for all to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));
create policy "own rows" on public.board_buys for all to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

-- The whole ingest in ONE transaction (a function body is one): upsert the board by break id, replace its spots,
-- mark the matching request priced. A concurrent second push of the same board waits on the board row's lock and
-- then replaces again, so there is never a half-replaced board. p_boards was validated by the endpoint.
create function public.ingest_boards(p_user uuid, p_boards jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  b jsonb;
  s jsonb;
  ord integer;
  bid uuid;
  n_boards integer := 0;
  n_spots integer := 0;
begin
  for b in select * from jsonb_array_elements(p_boards) loop
    insert into public.boards as t (user_id, break_id, url, seller, title, product, box_kind, boxes, mechanic, currency, starts_at,
                                    sold_out, box_cost_cents, model, priced_at, status, volatile, classification, discount, last_ingested_at)
    values (p_user, b->>'break_id', b->>'url', b->>'seller', b->>'title', b->>'product', b->>'box_kind', (b->>'boxes')::int,
            b->>'mechanic', b->>'currency', (b->>'starts_at')::timestamptz, coalesce((b->>'sold_out')::boolean, false),
            (b->>'box_cost_cents')::int, b->>'model', (b->>'priced_at')::timestamptz, b->>'status',
            coalesce((b->>'volatile')::boolean, false), b->>'classification', coalesce((b->>'discount')::numeric, 0), now())
    on conflict (user_id, break_id) do update set
      url = excluded.url, seller = excluded.seller, title = excluded.title, product = excluded.product, box_kind = excluded.box_kind,
      boxes = excluded.boxes, mechanic = excluded.mechanic, currency = excluded.currency, starts_at = excluded.starts_at,
      sold_out = excluded.sold_out, box_cost_cents = excluded.box_cost_cents, model = excluded.model, priced_at = excluded.priced_at,
      status = excluded.status, volatile = excluded.volatile, classification = excluded.classification,
      discount = excluded.discount, last_ingested_at = now()
    returning t.id into bid;

    delete from public.board_spots where board_id = bid;
    for s, ord in select e.value, (e.ordinality - 1)::int from jsonb_array_elements(b->'spots') with ordinality as e loop
      insert into public.board_spots (board_id, idx, user_id, name, kind, product, ask_cents, sold_cents, room_cents, room_n,
                                      card_cents, card_coverage, max_bid_cents)
      values (bid, ord, p_user, s->>'name', s->>'kind', s->>'product', (s->>'ask_cents')::int, (s->>'sold_cents')::int,
              (s->>'room_cents')::int, (s->>'room_n')::int, (s->>'card_cents')::int, (s->>'card_coverage')::numeric, (s->>'max_bid_cents')::int);
      n_spots := n_spots + 1;
    end loop;

    update public.board_requests set status = 'priced', reason = null, updated_at = now()
      where user_id = p_user and break_id = b->>'break_id' and status <> 'priced';
    n_boards := n_boards + 1;
  end loop;
  return jsonb_build_object('boards', n_boards, 'spots', n_spots);
end $$;

-- the endpoint calls it with the secret key (service_role); nobody else may
revoke all on function public.ingest_boards(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_boards(uuid, jsonb) to service_role;
