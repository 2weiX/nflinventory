-- 0011_lots.sql: Feature B, lots. Several cards are listed on eBay as ONE lot listing.
-- Additive only: two new tables, one new nullable column, one trigger.
--
-- A card with cards.lot_id set belongs to a lot (draft, listed or sold). While the lot is draft or
-- listed the card is "in lot": the listing paths refuse to draft it individually. The card's own status
-- stays as it was until the lot sells, then every member becomes sold (the app writes the sale rows).

create table public.lots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  price_cents integer not null check (price_cents > 0),
  status text not null default 'draft' check (status in ('draft', 'listed', 'sold')),
  ebay_sku text,
  ebay_offer_id text,
  ebay_item_id text,
  created_at timestamptz not null default now(),
  sold_at timestamptz,
  -- the (id, user_id) pair lets lot_cards reference the lot AND its owner together,
  -- so a member row can never be attached to another user's lot
  constraint lots_id_user_key unique (id, user_id)
);
create index lots_user_status_idx on public.lots (user_id, status);

create table public.lot_cards (
  lot_id uuid not null references public.lots(id) on delete cascade,
  card_id uuid not null references public.cards(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  unique (lot_id, card_id),
  -- the composite pair: a member row can only ever reference a lot the same user owns
  foreign key (lot_id, user_id) references public.lots (id, user_id) on delete cascade
);
create index lot_cards_card_idx on public.lot_cards (card_id);

alter table public.cards add column if not exists lot_id uuid references public.lots(id) on delete set null;
create index cards_lot_idx on public.cards (lot_id) where lot_id is not null;

alter table public.lots enable row level security;
alter table public.lot_cards enable row level security;

create policy "own rows" on public.lots for all to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));
create policy "own rows" on public.lot_cards for all to authenticated
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

-- The refusal that holds for every writer that touches the listings table (app lib, MCP inventory
-- writes, SQL): no individual listing row for a card whose lot is still live. The MCP single-card
-- draft path keeps its own refusal inside draft_from_card (it writes eBay offers, not listings rows).
create function public.refuse_listing_for_lot_card() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from public.cards c join public.lots l on l.id = c.lot_id
    where c.id = new.card_id and l.status in ('draft', 'listed')
  ) then
    raise exception 'card % is in a live lot and cannot be listed individually', new.card_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger listings_refuse_lot_card before insert or update of card_id on public.listings
  for each row execute function public.refuse_listing_for_lot_card();

-- A lot sale's per-card allocation rows are unique per card: a double mark-sold (two clicks, two
-- services) cannot insert the second set, the unique index turns the race into a loud failure.
create unique index sales_lot_note_unique on public.sales (card_id, notes)
  where notes like 'lot:%';

-- The harness MCP role (create_role.sql) was granted the tables that existed then; the lot tools need these two.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'nfl_mcp') then
    grant select, insert, update, delete on public.lots, public.lot_cards to nfl_mcp;
  end if;
end $$;
