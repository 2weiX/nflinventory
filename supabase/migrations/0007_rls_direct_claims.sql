-- 0007_rls_direct_claims.sql
-- Replaces auth.uid() in every public-schema RLS policy with the JWT-claim session
-- setting read directly: current_setting('request.jwt.claim.sub').
--
-- Why: Supabase's 2024 auth-schema lockdown revoked execute on auth.* from custom
-- roles, which broke service connections that legitimately identify as a user via
-- the claim GUCs (the harness inventory MCP does exactly this, issue #14's ruling).
-- PostgREST sets request.jwt.claim.sub per request, so the app's behavior is
-- unchanged - the expression resolves the same value auth.uid() resolved.
--
-- Safe to re-run (CREATE OR REPLACE via ALTER POLICY).
-- Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -f migrations/0007_rls_direct_claims.sql

begin;

alter policy "own rows" on public.cards
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "own rows" on public.sales
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "own rows" on public.listings
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "own rows" on public.import_batches
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "own rows" on public.ebay_tokens
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "card_values_owner" on public.card_values
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "own checklist cache" on public.checklist_cache
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

alter policy "ebay_comps_cache_owner" on public.ebay_comps_cache
  using (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid))
  with check (user_id = (select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid));

commit;

-- verify: every policy should now read the claim setting, not auth.uid()
select tablename, policyname, qual from pg_policies
 where schemaname = 'public' and qual like '%request.jwt.claim.sub%';
