-- 0013_engineering_hardening.sql: database guards that matter once sign-ups are open. Additive only.
--   1. user_id defaults read the JWT claim (like the RLS policies since 0007/0008), not auth.uid()
--   2. card_id foreign keys also pin the OWNER: a row can only point at a card of the same user
--   3. one live eBay draft per card (a double click / second instance cannot make two)
--   4. cards.unverified lifecycle: cleared when the owner fixes the identity by hand
--   5. card_rollup: one row per (status, set), so inventory_summary never pages one row per card
-- Safe to run in a transaction. Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -1 -f supabase/migrations/0013_engineering_hardening.sql
-- Not applied by the agent that wrote it: it adds constraints that validate existing rows, so it is
-- applied (and its failure, if any, read) by whoever merges it.

-- 1. user_id defaults ------------------------------------------------------------------------------------
-- auth.uid() is not executable by custom roles since Supabase's auth-schema lockdown; the claim expression is
-- what PostgREST sets anyway, so behaviour for the app is unchanged. No sub claim -> NULL -> the insert is refused.
create or replace function public.request_user_id() returns uuid
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

alter table public.import_batches   alter column user_id set default public.request_user_id();
alter table public.cards            alter column user_id set default public.request_user_id();
alter table public.listings         alter column user_id set default public.request_user_id();
alter table public.sales            alter column user_id set default public.request_user_id();
alter table public.card_values      alter column user_id set default public.request_user_id();
alter table public.ebay_comps_cache alter column user_id set default public.request_user_id();
alter table public.checklist_cache  alter column user_id set default public.request_user_id();
alter table public.ebay_tokens      alter column user_id set default public.request_user_id();
alter table public.ebay_oauth_states alter column user_id set default public.request_user_id();
alter table public.ebay_alerts       alter column user_id set default public.request_user_id();
alter table public.lots             alter column user_id set default public.request_user_id();
alter table public.lot_cards        alter column user_id set default public.request_user_id();

-- 2. composite card/owner foreign keys ------------------------------------------------------------------------
-- RLS only checks user_id on the row being written; the plain FK card_id -> cards(id) accepts ANY card id, so
-- with sign-ups open user A could attach a sale, listing or value to user B's card. The pair (card_id, user_id)
-- must exist in cards. The plain FKs stay (they carry the same cascade); this adds the owner check.
alter table public.cards add constraint cards_id_user_key unique (id, user_id);

alter table public.listings         add constraint listings_card_owner_fkey         foreign key (card_id, user_id) references public.cards (id, user_id) on delete cascade;
alter table public.sales            add constraint sales_card_owner_fkey            foreign key (card_id, user_id) references public.cards (id, user_id) on delete cascade;
alter table public.card_values      add constraint card_values_card_owner_fkey      foreign key (card_id, user_id) references public.cards (id, user_id) on delete cascade;
alter table public.ebay_comps_cache add constraint ebay_comps_cache_card_owner_fkey foreign key (card_id, user_id) references public.cards (id, user_id) on delete cascade;
alter table public.lot_cards        add constraint lot_cards_card_owner_fkey        foreign key (card_id, user_id) references public.cards (id, user_id) on delete cascade;
-- (cards.lot_id -> lots has the same gap; its composite FK needs ON DELETE SET NULL (lot_id) and is left for its own change.)

-- 3. one live eBay draft per card ------------------------------------------------------------------------------
create unique index listings_one_ebay_draft_per_card on public.listings (card_id) where channel = 'ebay' and status = 'draft';

-- 4. cards.unverified lifecycle ----------------------------------------------------------------------------------
-- Set: mass entry or a scan that matched no checklist row creates the card with unverified = true.
-- Cleared: here, when the owner edits an unverified card's identity (player, number, set, year, brand) and the
-- result is complete (real player name, number and set) - they identified it by hand. Also clearable explicitly
-- (card page button, MCP update_card unverified:false). Never set again by an edit.
create function public.clear_unverified_on_identity_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.unverified and new.unverified
     and (new.player_names, new.card_number, new.set_name, new.year, new.brand)
         is distinct from (old.player_names, old.card_number, old.set_name, old.year, old.brand)
     and btrim(new.player_names) <> '' and new.player_names <> 'Unknown (unverified)'
     and btrim(new.card_number) <> '' and btrim(coalesce(new.set_name, '')) <> '' then
    new.unverified := false;
  end if;
  return new;
end $$;

create trigger cards_clear_unverified before update on public.cards
  for each row execute function public.clear_unverified_on_identity_edit();

-- 5. rollup for inventory_summary --------------------------------------------------------------------------------
-- value = Price (comp), else Est. price, else 0: the same rule as the tool. security_invoker: RLS applies.
create view public.card_rollup with (security_invoker = true) as
select user_id, status::text as status, year, brand, set_name,
       count(*)::integer as count,
       coalesce(sum(coalesce(comp_cents, estimate_cents, 0)), 0)::bigint as value_cents,
       coalesce(sum(coalesce(cost_cents, 0)), 0)::bigint as cost_cents
from public.cards
group by user_id, status, year, brand, set_name;
