-- Exemplaren die uit de spreadsheet verdwijnen en nooit zijn uitgeleend, automatisch opruimen; anders duidelijke melding met nummers.
create or replace function public.publish_catalog_snapshot(snapshot jsonb, p_source_hash text, p_source_modified_at timestamptz)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  item jsonb;
  old_id text;
  uid uuid;
  product_count integer := 0;
  unit_count integer := 0;
  suitability_count integer := 0;
begin
  perform pg_advisory_xact_lock(1984310);
  if jsonb_typeof(snapshot->'products') <> 'array'
     or jsonb_typeof(snapshot->'units') <> 'array'
     or jsonb_typeof(snapshot->'compatibility') <> 'array' then
    raise exception 'Ongeldige catalogussnapshot';
  end if;
  if exists (select 1 from public.catalog_products p
    where not exists (select 1 from jsonb_array_elements(snapshot->'products') x where x->>'id'=p.id)) then
    raise exception 'Een bestaande product-ID ontbreekt in Excel';
  end if;
  -- Exemplaren die uit de spreadsheet zijn gehaald en nooit zijn uitgeleend, verdwijnen ook hier.
  delete from public.tablet_suitability t using public.inventory_units u
    where t.unit_id=u.id
      and not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
      and not exists (select 1 from public.unit_allocations a where a.unit_id=u.id);
  delete from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
      and not exists (select 1 from public.unit_allocations a where a.unit_id=u.id);
  select string_agg(u.code, ', ' order by u.code) into old_id from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code);
  if old_id is not null then
    raise exception 'Exemplaren ontbreken in de spreadsheet maar zijn al eens uitgeleend: %. Zet ze terug met status afgevoerd.', old_id;
  end if;
  old_id := null;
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
    if item->>'source_status' <> 'inzetbaar' and exists (
      select 1 from public.unit_allocations a join public.inventory_units u on u.id=a.unit_id
      where u.code=item->>'code' and a.active) then
      raise exception 'Exemplaar % heeft een actieve boeking', item->>'code';
    end if;
    insert into public.inventory_units(code,product_id,asset_number,source_status,checked_on,note)
      values(item->>'code',item->>'product_id',item->>'asset_number',item->>'source_status',
             nullif(item->>'checked_on','')::date,item->>'note')
    on conflict(code) do update set asset_number=excluded.asset_number,
      source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note,updated_at=now();
    unit_count := unit_count + 1;
  end loop;
  delete from public.tablet_suitability;
  for item in select * from jsonb_array_elements(snapshot->'compatibility') loop
    select id into uid from public.inventory_units where code=item->>'code' and product_id='ix-ipad';
    if uid is null then raise exception 'Onbekende tablet %', item->>'code'; end if;
    insert into public.tablet_suitability(unit_id,product_id,app_ok,license_ok,expires_on,checked_on)
      values(uid,item->>'product_id',(item->>'app_ok')::boolean,(item->>'license_ok')::boolean,
             nullif(item->>'expires_on','')::date,nullif(item->>'checked_on','')::date);
    suitability_count := suitability_count + 1;
  end loop;
  update public.catalog_sync_state set published_hash=p_source_hash,published_at=now() where singleton;
  insert into public.catalog_sync_runs(source_hash,source_modified_at,state,details)
    values(p_source_hash,p_source_modified_at,'success',jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count));
  return jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count);
end;
$$;
