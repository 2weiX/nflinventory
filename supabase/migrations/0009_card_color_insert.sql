-- 0009: the scan review asked for a plain colour and a named insert family.
-- color: the plain colour of the parallel (teal, red, orange...)
-- insert_name: the insert family the card belongs to (Ball of Duty, Destiny...)
alter table public.cards add column if not exists color text;
alter table public.cards add column if not exists insert_name text;
