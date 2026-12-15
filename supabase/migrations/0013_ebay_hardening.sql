-- 0013_ebay_hardening.sql (S21): additive only.
--  * ebay_oauth_states: server-side OAuth state, so the Supabase JWT no longer rides in the URL eBay logs.
--  * ebay_alerts: owner-visible alerts (an eBay account-deletion erase that failed, ...).
-- Both tables are written by the server's secret key. RLS is on; ebay_oauth_states has no policy at all
-- (nobody but the service role can read it), ebay_alerts lets the signed-in owner read and dismiss.

create table public.ebay_oauth_states (
  state_hash text primary key,                 -- sha256 of the `state` handle sent to eBay
  browser_hash text not null,                  -- sha256 of the secret held in the HttpOnly cookie
  user_id uuid not null references auth.users(id) on delete cascade,
  ret text not null default '/',
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index ebay_oauth_states_expires_idx on public.ebay_oauth_states (expires_at);
alter table public.ebay_oauth_states enable row level security;

create table public.ebay_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,  -- null = the erase could not name the owner
  kind text not null,
  message text not null,
  detail jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index ebay_alerts_open_idx on public.ebay_alerts (created_at desc) where resolved_at is null;
alter table public.ebay_alerts enable row level security;

create policy "owner reads alerts" on public.ebay_alerts for select to authenticated
  using (user_id is null or user_id = (select auth.uid()));
create policy "owner resolves alerts" on public.ebay_alerts for update to authenticated
  using (user_id is null or user_id = (select auth.uid()))
  with check (user_id is null or user_id = (select auth.uid()));
