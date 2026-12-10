-- Voorraadbeheer vanuit het beheerscherm: exemplaar wijzigen, toevoegen of verwijderen.
-- De edge function sync-catalog roept dit eerst aan met p_apply=false (controle), schrijft dan
-- de wijziging naar de Google Spreadsheet en roept het daarna aan met p_apply=true.
create or replace function public.staff_unit_change(p_op jsonb, p_apply boolean, p_staff text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_type text := p_op->>'type';
  v_code text := btrim(coalesce(p_op->>'code',''));
  v_status text := nullif(btrim(coalesce(p_op->>'status','')),'');
  v_checked date := nullif(btrim(coalesce(p_op->>'checked_on','')),'')::date;
  v_unit public.inventory_units%rowtype;
begin
  perform pg_advisory_xact_lock(1984310);
  if v_code = '' then raise exception 'Vul een exemplaarnummer in.'; end if;
  if v_status is not null and v_status not in ('concept','inzetbaar','buiten_gebruik','afgevoerd') then
    raise exception 'Ongeldige status.';
  end if;
  if v_type in ('update','delete') then
    select * into v_unit from public.inventory_units where lower(code) = lower(v_code);
    if not found then raise exception 'Exemplaar % bestaat niet.', v_code; end if;
  end if;

  if v_type = 'update' then
    v_status := coalesce(v_status, v_unit.source_status);
    v_checked := case when p_op ? 'checked_on' then v_checked else v_unit.checked_on end;
    if v_status = 'inzetbaar' and v_checked is null then
      raise exception 'Vul een controledatum in om % inzetbaar te maken.', v_unit.code;
    end if;
    if v_status <> 'inzetbaar' and exists (select 1 from public.unit_allocations
        where unit_id = v_unit.id and active) then
      raise exception '% heeft nog een reservering of uitlening. Wijzig of rond die eerst af.', v_unit.code;
    end if;
    if p_apply then
      update public.inventory_units set source_status = v_status, checked_on = v_checked,
        asset_number = case when p_op ? 'asset_number' then btrim(p_op->>'asset_number') else asset_number end,
        note = case when p_op ? 'note' then btrim(p_op->>'note') else note end,
        updated_at = now()
      where id = v_unit.id;
    end if;
    return jsonb_build_object('code', v_unit.code, 'product_id', v_unit.product_id, 'status', v_status,
      'checked_on', v_checked);

  elsif v_type = 'add' then
    if lower(v_code) like 'demo-%' then raise exception 'Gebruik een echt blijvend exemplaarnummer.'; end if;
    if exists (select 1 from public.inventory_units where lower(code) = lower(v_code)) then
      raise exception 'Exemplaarnummer % bestaat al.', v_code;
    end if;
    if not exists (select 1 from public.catalog_products where id = p_op->>'product_id') then
      raise exception 'Kies een bestaand product.';
    end if;
    v_status := coalesce(v_status, 'concept');
    if v_status = 'inzetbaar' and v_checked is null then
      raise exception 'Vul een controledatum in om het exemplaar inzetbaar te maken.';
    end if;
    if p_apply then
      insert into public.inventory_units(code, product_id, asset_number, source_status, checked_on, note)
      values (v_code, p_op->>'product_id', btrim(coalesce(p_op->>'asset_number','')), v_status, v_checked,
              btrim(coalesce(p_op->>'note','')));
    end if;
    return jsonb_build_object('code', v_code, 'product_id', p_op->>'product_id', 'status', v_status,
      'checked_on', v_checked);

  elsif v_type = 'delete' then
    if exists (select 1 from public.unit_allocations where unit_id = v_unit.id)
       or exists (select 1 from public.tablet_suitability where unit_id = v_unit.id) then
      raise exception '% is al eens gereserveerd of gekoppeld. Zet de status op afgevoerd in plaats van verwijderen.', v_unit.code;
    end if;
    if p_apply then delete from public.inventory_units where id = v_unit.id; end if;
    return jsonb_build_object('code', v_unit.code, 'deleted', true);
  end if;
  raise exception 'Onbekende voorraadactie.';
end;
$$;
revoke all on function public.staff_unit_change(jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.staff_unit_change(jsonb, boolean, text) to service_role;
