-- 0013_ebay_hardening.sql (S21): additive only.
--  * ebay_oauth_states: server-side OAuth state, so the Supabase JWT no longer rides in the URL eBay logs.
--  * ebay_alerts: owner-visible alerts (an eBay account-deletion erase that failed, ...).
--  * mcp_gate_hits + mcp_gate_take(): the cross-instance rate limit in front of the football MCP's shared cap
--    (Vercel instances do not share memory, so the counters live here).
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
-- Only the server (service key) touches the OAuth states; users get no access at all.
create policy "no client access" on public.ebay_oauth_states for all to authenticated
  using (false) with check (false);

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

-- Sliding-window counters shared by every server instance. Only the service role can touch them.
create table public.mcp_gate_hits (
  key text not null,
  hit_at timestamptz not null default now()
);
create index mcp_gate_hits_key_idx on public.mcp_gate_hits (key, hit_at);
create index mcp_gate_hits_at_idx on public.mcp_gate_hits (hit_at);
alter table public.mcp_gate_hits enable row level security;

-- Atomic: returns true (and records nothing) when `p_key` already has `p_limit` hits in the window, otherwise
-- records a hit and returns false. The advisory lock serialises concurrent callers on the same key.
create function public.mcp_gate_take(p_key text, p_limit int, p_window_seconds int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key, 0));
  delete from public.mcp_gate_hits where hit_at < now() - interval '1 hour';
  select count(*) into n from public.mcp_gate_hits
    where key = p_key and hit_at >= now() - make_interval(secs => p_window_seconds);
  if n >= p_limit then return true; end if;
  insert into public.mcp_gate_hits (key) values (p_key);
  return false;
end $$;
revoke all on function public.mcp_gate_take(text, int, int) from public, anon, authenticated;
grant execute on function public.mcp_gate_take(text, int, int) to service_role;
