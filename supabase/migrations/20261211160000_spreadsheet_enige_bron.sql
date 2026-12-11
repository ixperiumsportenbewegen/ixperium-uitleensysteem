-- De spreadsheet is de enige bron: verdwenen exemplaren/producten blokkeren de sync niet meer.
-- Nooit gebruikt -> verwijderen; met geschiedenis -> afgevoerd (exemplaar) of verborgen (product).
-- Verwijderen in beheer kan altijd; met geschiedenis wordt het exemplaar afgevoerd.

create or replace function public.publish_catalog_snapshot(snapshot jsonb, p_source_hash text, p_source_modified_at timestamptz)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  item jsonb;
  old_id text;
  uid uuid;
  product_count integer := 0;
  unit_count integer := 0;
  suitability_count integer := 0;
  removed_units integer := 0;
  retired_units integer := 0;
  removed_products integer := 0;
  hidden_products integer := 0;
begin
  perform pg_advisory_xact_lock(1984310);
  if jsonb_typeof(snapshot->'products') <> 'array'
     or jsonb_typeof(snapshot->'units') <> 'array'
     or jsonb_typeof(snapshot->'compatibility') <> 'array' then
    raise exception 'Ongeldige catalogussnapshot';
  end if;
  for item in select * from jsonb_array_elements(snapshot->'products') loop
    insert into public.catalog_products(id,name,category_id,category_name,featured,one_liner,description,
      education,image_url,youtube_url,catalog_status,sort_order,tablet_mode,inventory_checked,
      catalog_visible,content_approved,reservation_email,reservation_subject,reservation_body)
    values(item->>'id',item->>'name',item->>'category_id',item->>'category_name',
      (item->>'featured')::boolean,item->>'one_liner',item->>'description',item->>'education',
      item->>'image_url',item->>'youtube_url',item->>'catalog_status',(item->>'sort_order')::integer,
      item->>'tablet_mode',(item->>'inventory_checked')::boolean,(item->>'catalog_visible')::boolean,
      (item->>'content_approved')::boolean,item->>'reservation_email',item->>'reservation_subject',item->>'reservation_body')
    on conflict(id) do update set name=excluded.name,category_id=excluded.category_id,
      category_name=excluded.category_name,featured=excluded.featured,one_liner=excluded.one_liner,
      description=excluded.description,education=excluded.education,image_url=excluded.image_url,
      youtube_url=excluded.youtube_url,catalog_status=excluded.catalog_status,sort_order=excluded.sort_order,
      tablet_mode=excluded.tablet_mode,inventory_checked=excluded.inventory_checked,
      catalog_visible=excluded.catalog_visible,content_approved=excluded.content_approved,
      reservation_email=excluded.reservation_email,reservation_subject=excluded.reservation_subject,
      reservation_body=excluded.reservation_body,updated_at=now();
    product_count := product_count + 1;
  end loop;
  for item in select * from jsonb_array_elements(snapshot->'units') loop
    select product_id into old_id from public.inventory_units where code=item->>'code';
    if old_id is not null and old_id <> item->>'product_id' then
      raise exception 'Exemplaar % mag niet naar ander product', item->>'code';
    end if;
    -- Een exemplaar met reserveringen mag wel op niet-inzetbaar (bijv. kapot); de werklijst meldt de reserveringen.
    insert into public.inventory_units(code,product_id,asset_number,source_status,checked_on,note)
      values(item->>'code',item->>'product_id',item->>'asset_number',item->>'source_status',
             nullif(item->>'checked_on','')::date,item->>'note')
    on conflict(code) do update set asset_number=excluded.asset_number,
      source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note,updated_at=now();
    unit_count := unit_count + 1;
  end loop;
  delete from public.tablet_suitability where true; -- pg_safeupdate eist een WHERE
  -- De spreadsheet is de bron. Exemplaren die er niet meer in staan:
  -- nooit geboekt -> verwijderen; wel geschiedenis -> afgevoerd (blijft voor de geschiedenis, verborgen in Voorraad).
  -- Lopende of toekomstige reserveringen op zo'n exemplaar verschijnen in de werklijst als 'Exemplaar niet inzetbaar'.
  with gone as (
    select u.id from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
  ), deleted as (
    delete from public.inventory_units u using gone g
    where u.id=g.id and not exists (select 1 from public.unit_allocations a where a.unit_id=u.id)
    returning u.id
  ) select count(*) into removed_units from deleted;
  update public.inventory_units u set source_status='afgevoerd', updated_at=now()
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
      and source_status <> 'afgevoerd';
  get diagnostics retired_units = row_count;
  for item in select * from jsonb_array_elements(snapshot->'compatibility') loop
    select id into uid from public.inventory_units where code=item->>'code' and product_id='ix-ipad';
    if uid is null then raise exception 'Onbekende tablet %', item->>'code'; end if;
    insert into public.tablet_suitability(unit_id,product_id,app_ok,license_ok,expires_on,checked_on)
      values(uid,item->>'product_id',(item->>'app_ok')::boolean,(item->>'license_ok')::boolean,
             nullif(item->>'expires_on','')::date,nullif(item->>'checked_on','')::date);
    suitability_count := suitability_count + 1;
  end loop;
  -- Producten die niet meer in de spreadsheet staan: zonder exemplaren en aanvragen verwijderen, anders verbergen.
  with gone as (
    select p.id from public.catalog_products p
    where not exists (select 1 from jsonb_array_elements(snapshot->'products') x where x->>'id'=p.id)
  ), deleted as (
    delete from public.catalog_products p using gone g
    where p.id=g.id
      and not exists (select 1 from public.inventory_units u where u.product_id=p.id)
      and not exists (select 1 from public.loan_request_items i where i.product_id=p.id)
    returning p.id
  ) select count(*) into removed_products from deleted;
  update public.catalog_products p set catalog_visible=false, updated_at=now()
    where not exists (select 1 from jsonb_array_elements(snapshot->'products') x where x->>'id'=p.id)
      and catalog_visible;
  get diagnostics hidden_products = row_count;
  update public.catalog_sync_state set published_hash=p_source_hash,published_at=now() where singleton;
  insert into public.catalog_sync_runs(source_hash,source_modified_at,state,details)
    values(p_source_hash,p_source_modified_at,'success',jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count,
      'removed_units',removed_units,'retired_units',retired_units,'removed_products',removed_products,'hidden_products',hidden_products));
  return jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count);
end;
$$;
revoke all on function public.publish_catalog_snapshot(jsonb,text,timestamptz) from public, anon, authenticated;
grant execute on function public.publish_catalog_snapshot(jsonb,text,timestamptz) to service_role;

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
    -- Verwijderen kan altijd. Met geschiedenis (ooit geboekt) blijft het exemplaar als afgevoerd bewaard.
    if exists (select 1 from public.unit_allocations where unit_id = v_unit.id) then
      if p_apply then
        delete from public.tablet_suitability where unit_id = v_unit.id;
        update public.inventory_units set source_status='afgevoerd', updated_at=now() where id = v_unit.id;
      end if;
      return jsonb_build_object('code', v_unit.code, 'deleted', false, 'retired', true);
    end if;
    if p_apply then
      delete from public.tablet_suitability where unit_id = v_unit.id;
      delete from public.inventory_units where id = v_unit.id;
    end if;
    return jsonb_build_object('code', v_unit.code, 'deleted', true);
  end if;
  raise exception 'Onbekende voorraadactie.';
end;
$$;
revoke all on function public.staff_unit_change(jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.staff_unit_change(jsonb, boolean, text) to service_role;

