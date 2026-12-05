-- Disk reclaim for the 500 MB limit (2026-12-04: 603 MB used).
-- Run in the Supabase SQL editor. Option A = recommended.
-- Each step is independent; comment out what you don't want.

-- ===== Option A (recommended): −~260 MB, keeps 30-day history =====
-- 1. drop the redundant index (fully covered by the unique key's variant_id prefix)
drop index if exists cc.card_price_variant_observed_idx;

-- 2. trim price rows older than 30 days (763k rows; the fair-price layer's
--    30-day medians and all live products keep their full history)
delete from cc.card_price where observed_on < current_date - 30;

-- 3. return the space to the OS (Supabase disk sizing follows this)
vacuum (full, analyze) cc.card_price;

-- ===== Option B (conservative): −~142 MB, keeps 60-day history =====
-- drop index if exists cc.card_price_variant_observed_idx;
-- delete from cc.card_price where observed_on < current_date - 60;
-- vacuum (full, analyze) cc.card_price;

-- ===== Check afterwards (should show ~345 MB / ~460 MB total) =====
-- select pg_size_pretty(sum(pg_total_relation_size(c.oid))) from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace
--   where c.relkind = 'r' and n.nspname = 'cc';
