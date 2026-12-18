-- S27m: remember WHERE the estimate came from, so the UI can badge every shown price (c = real comp,
-- e = derived estimate, l = based on a listing). Additive: one nullable column, and set_card_price (0015)
-- also stamps it. OWNER-APPLIED. Re-running is safe.
alter table public.cards add column if not exists estimate_source text;

create or replace function public.set_card_price(
  p_card_id uuid,
  p_comp_cents integer,
  p_estimate_cents integer,
  p_source text
) returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_rows integer;
  v_value integer;
begin
  if p_comp_cents is null and p_estimate_cents is null then
    raise exception 'set_card_price: nothing to write';
  end if;
  update public.cards
     set comp_cents      = coalesce(p_comp_cents, comp_cents),
         estimate_cents  = coalesce(p_estimate_cents, estimate_cents),
         estimate_source = coalesce(p_source, estimate_source)
   where id = p_card_id;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'set_card_price: card not found' using errcode = 'P0002';
  end if;
  for v_value in select distinct v from unnest(array[p_comp_cents, p_estimate_cents]) as t(v) where v is not null loop
    insert into public.card_values (card_id, value_cents, source) values (p_card_id, v_value, p_source);
  end loop;
end;
$$;

grant execute on function public.set_card_price(uuid, integer, integer, text) to authenticated;
