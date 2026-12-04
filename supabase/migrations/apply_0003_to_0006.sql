-- Combined: migrations 0003-0006, in order. Paste into the Supabase SQL editor.
-- (One-shot application; each block is idempotent-safe per its own file header.)

-- ===== 0003_checklist_cache.sql =====
-- S17 quick mass entry: per-set checklist cache + an "unverified" flag on cards.
-- Additive only. The cache is filled per set by the harness (it can reach the football MCP);
-- the app only reads it. checklist_date records which MCP checklist version a set came from.

create table public.checklist_cache (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  set_key text not null,          -- normalized set name: lowercase letters+digits only, e.g. "2026toppsflagship"
  set_label text not null,        -- display name, e.g. "2026 Topps Flagship"
  card_no text not null,
  player_names text not null,
  team text,
  subset text,
  parallel text,                  -- null/empty = base card
  serial_to integer,
  is_rookie boolean not null default false,
  is_auto boolean not null default false,
  is_patch boolean not null default false,
  checklist_date date,            -- the MCP's checklist date for this set (stale-cache visibility)
  fetched_at timestamptz not null default now()
);
create index checklist_cache_lookup_idx on public.checklist_cache (user_id, set_key, card_no);

alter table public.checklist_cache enable row level security;
create policy "own checklist cache" on public.checklist_cache
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table public.cards
  add column unverified boolean not null default false;
comment on column public.cards.unverified is 'Created by mass entry with no checklist match (free text)';

-- ===== 0004_card_values.sql =====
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

-- ===== 0005_ebay_tokens.sql =====
-- S11: per-user eBay OAuth refresh token, stored AES-256-GCM encrypted (key: EBAY_TOKEN_ENCRYPTION_KEY,
-- server-only). Additive only.
create table ebay_tokens (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  refresh_token_enc text not null,
  refresh_expires_at timestamptz,
  ebay_user_id text,          -- eBay immutable userId, used to honour marketplace account-deletion notices
  ebay_username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ebay_tokens_ebay_user_idx on ebay_tokens (ebay_user_id);
create index ebay_tokens_ebay_username_idx on ebay_tokens (ebay_username);

create trigger ebay_tokens_updated_at before update on ebay_tokens
  for each row execute function set_updated_at();

alter table ebay_tokens enable row level security;
create policy "own rows" on ebay_tokens for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ===== 0006_checklist_cache_year_brand_key.sql =====
-- Fix round 2 (#35, #36, #37): checklist_cache gets year, brand and a normalised card key.
-- Additive only: three generated columns (computed from set_label / card_no, so the harness that fills the
-- cache needs no change and they can never drift). Mirrors lib/entry.ts: cardKey() and parseSetLabel().
--   card_key: lowercase, no leading '#', no spaces, no leading zeros ("007" and "7" share a key).
--   year:     a leading 4-digit year in set_label ("2026 Topps Chrome" -> 2026), else null.
--   brand:    first known brand word in set_label, else null.

alter table public.checklist_cache
  add column card_key text generated always as (
    regexp_replace(regexp_replace(regexp_replace(lower(card_no), '^#', ''), '\s+', '', 'g'), '^0+(?=\d)', '')
  ) stored,
  add column year integer generated always as (
    substring(set_label from '^((?:19|20)[0-9]{2})(?![0-9])')::integer
  ) stored,
  add column brand text generated always as (
    case
      when set_label ~* '(^|[^a-z])upper deck([^a-z]|$)' then 'Upper Deck'
      when set_label ~* '(^|[^a-z])topps([^a-z]|$)' then 'Topps'
      when set_label ~* '(^|[^a-z])panini([^a-z]|$)' then 'Panini'
      when set_label ~* '(^|[^a-z])donruss([^a-z]|$)' then 'Donruss'
      when set_label ~* '(^|[^a-z])bowman([^a-z]|$)' then 'Bowman'
      when set_label ~* '(^|[^a-z])leaf([^a-z]|$)' then 'Leaf'
      when set_label ~* '(^|[^a-z])score([^a-z]|$)' then 'Score'
      when set_label ~* '(^|[^a-z])fleer([^a-z]|$)' then 'Fleer'
      else null
    end
  ) stored;

create index checklist_cache_key_idx on public.checklist_cache (user_id, set_key, card_key);

