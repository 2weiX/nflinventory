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
