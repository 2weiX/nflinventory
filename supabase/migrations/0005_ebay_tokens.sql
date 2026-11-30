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
