-- 0013_user_id_claim_defaults.sql (issue #48 item #11)
-- The user_id column defaults still called auth.uid(), which custom roles (the harness inventory MCP) cannot
-- execute since Supabase's auth-schema lockdown. Use the same claim expression as the policies (0008) instead.
-- Only the DEFAULT changes: no existing row is touched, PostgREST behaves identically, and a request with no
-- claim still yields NULL, so the NOT NULL constraint rejects the insert (fails closed).
-- Safe to re-run.

begin;

alter table public.import_batches alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.cards alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.listings alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.sales alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.checklist_cache alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.card_values alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.ebay_comps_cache alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

alter table public.ebay_tokens alter column user_id set default
  (coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid;

commit;
