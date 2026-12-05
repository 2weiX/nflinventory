-- 0008_rls_claim_fallback.sql
-- Hardens the 0007 policy expression: newer PostgREST versions set only the
-- request.jwt.claims JSON and drop the legacy per-claim GUCs, so read the sub
-- claim from whichever is present. auth.uid() itself does exactly this coalesce;
-- 0007 dropped the fallback without evidence PostgREST still sets the legacy GUC.
-- Fails closed either way: no sub -> NULL -> every row denied.
--
-- Safe to re-run. Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -f migrations/0008_rls_claim_fallback.sql

begin;

alter policy "own rows" on public.cards
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "own rows" on public.sales
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "own rows" on public.listings
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "own rows" on public.import_batches
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "own rows" on public.ebay_tokens
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "card_values_owner" on public.card_values
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "own checklist cache" on public.checklist_cache
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

alter policy "ebay_comps_cache_owner" on public.ebay_comps_cache
  using (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid))
  with check (user_id = (select coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid));

commit;
