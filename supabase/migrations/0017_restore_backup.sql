-- S6b: atomic backup restore. One function call = one transaction: the duplicate check and all four inserts
-- (cards, listings, sales, card_values) commit together or not at all, so a failure can never leave a partial restore.
-- Additive: a new function only. SECURITY INVOKER: the caller's RLS applies, every row is stamped with auth.uid().
-- Returns jsonb, never a half-state:
--   {"ok": true,  "restored": {cards, listings, sales, value_history}}
--   {"ok": false, "error": "duplicates", "conflicts": {table: {"count": n, "ids": [first 5]}}}   (ids the user already has; nothing written)
--   {"ok": false, "error": "id_taken" | "dangling" | "malformed", "message": "..."}               (global id clash, bad FK, bad value; everything rolled back)
-- Ids are global primary keys, so an id owned by ANOTHER user is invisible to the pre-check (RLS) but still fails the
-- insert with a unique violation; that is caught here and rolls the whole function back.

create or replace function public.restore_backup(p_backup jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_cards jsonb := coalesce(p_backup -> 'cards', '[]'::jsonb);
  v_listings jsonb := coalesce(p_backup -> 'listings', '[]'::jsonb);
  v_sales jsonb := coalesce(p_backup -> 'sales', '[]'::jsonb);
  v_values jsonb := coalesce(p_backup -> 'value_history', '[]'::jsonb);
  v_conflicts jsonb := '{}'::jsonb;
  v_n integer;
  v_ids text[];
  v_counts jsonb := '{}'::jsonb;
  v_detail text;
begin
  if v_uid is null then
    raise exception 'restore_backup: not signed in' using errcode = '28000';
  end if;

  begin
    -- 1. duplicates among the rows this user can see: any hit refuses the entire restore before a write
    select count(*), coalesce((array_agg(c.id::text order by c.id))[1:5], '{}') into v_n, v_ids
      from public.cards c where c.id in (select (r ->> 'id')::uuid from jsonb_array_elements(v_cards) r);
    if v_n > 0 then v_conflicts := v_conflicts || jsonb_build_object('cards', jsonb_build_object('count', v_n, 'ids', to_jsonb(v_ids))); end if;
    select count(*), coalesce((array_agg(c.id::text order by c.id))[1:5], '{}') into v_n, v_ids
      from public.listings c where c.id in (select (r ->> 'id')::uuid from jsonb_array_elements(v_listings) r);
    if v_n > 0 then v_conflicts := v_conflicts || jsonb_build_object('listings', jsonb_build_object('count', v_n, 'ids', to_jsonb(v_ids))); end if;
    select count(*), coalesce((array_agg(c.id::text order by c.id))[1:5], '{}') into v_n, v_ids
      from public.sales c where c.id in (select (r ->> 'id')::uuid from jsonb_array_elements(v_sales) r);
    if v_n > 0 then v_conflicts := v_conflicts || jsonb_build_object('sales', jsonb_build_object('count', v_n, 'ids', to_jsonb(v_ids))); end if;
    select count(*), coalesce((array_agg(c.id::text order by c.id))[1:5], '{}') into v_n, v_ids
      from public.card_values c where c.id in (select (r ->> 'id')::uuid from jsonb_array_elements(v_values) r);
    if v_n > 0 then v_conflicts := v_conflicts || jsonb_build_object('value_history', jsonb_build_object('count', v_n, 'ids', to_jsonb(v_ids))); end if;
    if v_conflicts <> '{}'::jsonb then
      return jsonb_build_object('ok', false, 'error', 'duplicates', 'conflicts', v_conflicts);
    end if;

    -- 2. inserts in foreign-key order. lot_id / import_batch_id are not in the backup's world: dropped.
    insert into public.cards
      select * from jsonb_populate_recordset(null::public.cards,
        (select coalesce(jsonb_agg((r - 'lot_id' - 'import_batch_id') || jsonb_build_object('user_id', v_uid)), '[]'::jsonb) from jsonb_array_elements(v_cards) r));
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('cards', v_n);
    insert into public.listings
      select * from jsonb_populate_recordset(null::public.listings,
        (select coalesce(jsonb_agg(r || jsonb_build_object('user_id', v_uid)), '[]'::jsonb) from jsonb_array_elements(v_listings) r));
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('listings', v_n);
    insert into public.sales
      select * from jsonb_populate_recordset(null::public.sales,
        (select coalesce(jsonb_agg(r || jsonb_build_object('user_id', v_uid)), '[]'::jsonb) from jsonb_array_elements(v_sales) r));
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sales', v_n);
    insert into public.card_values
      select * from jsonb_populate_recordset(null::public.card_values,
        (select coalesce(jsonb_agg(r || jsonb_build_object('user_id', v_uid)), '[]'::jsonb) from jsonb_array_elements(v_values) r));
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('value_history', v_n);

    return jsonb_build_object('ok', true, 'restored', v_counts);
  exception
    -- the block above is a subtransaction: reaching a handler has already rolled back every insert it made
    when unique_violation then
      get stacked diagnostics v_detail = pg_exception_detail;
      return jsonb_build_object('ok', false, 'error', 'id_taken', 'message', 'An id in this file is already used by another record (' || coalesce(v_detail, sqlerrm) || ').');
    when foreign_key_violation then
      get stacked diagnostics v_detail = pg_exception_detail;
      return jsonb_build_object('ok', false, 'error', 'dangling', 'message', 'A row points at a record that is neither in the file nor in your inventory (' || coalesce(v_detail, sqlerrm) || ').');
    when not_null_violation or check_violation or invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range or invalid_datetime_format or string_data_right_truncation then
      return jsonb_build_object('ok', false, 'error', 'malformed', 'message', sqlerrm);
  end;
end;
$$;

grant execute on function public.restore_backup(jsonb) to authenticated;
