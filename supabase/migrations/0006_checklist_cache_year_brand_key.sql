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
