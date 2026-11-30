-- S9: value history per card + cache for the price-research screen.
-- Additive only. Money is integer cents.

create table public.card_values (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  card_id uuid not null references public.cards(id) on delete cascade,
  value_cents integer not null check (value_cents >= 0),
  source text not null,       -- e.g. 'manual', 'football:pc', 'football:sold_rate'
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index card_values_card_idx on public.card_values (card_id, observed_at desc);

alter table public.card_values enable row level security;
create policy card_values_owner on public.card_values
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Cached eBay comps (last-3 asking prices) per card, so repeated views don't re-query.
-- The comps are written by /api/cards/[id]/comps; one row per card.
create table public.ebay_comps_cache (
  card_id uuid primary key references public.cards(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  query text not null,
  comps jsonb not null default '[]'::jsonb,   -- [{title, price_cents, url, listed_at}]
  fetched_at timestamptz not null default now()
);

alter table public.ebay_comps_cache enable row level security;
create policy ebay_comps_cache_owner on public.ebay_comps_cache
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
