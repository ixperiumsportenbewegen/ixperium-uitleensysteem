-- Exemplaar niet meer inzetbaar (bijv. kapot) blokkeert de sync niet meer. Reserveringen op zo'n exemplaar
-- komen als melding in de werklijst: beheerder kiest een ander exemplaar of laat het bewust staan.
alter table public.loan_requests add column if not exists unit_issue_ack_at timestamptz;
alter table public.loan_requests add column if not exists unit_issue_ack_by text;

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
  select string_agg(u.code, ', ' order by u.code) into old_id from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code);
  if old_id is not null then
    raise exception 'Deze exemplaren staan in het systeem maar ontbreken in de spreadsheet: %. Zet ze terug op het blad Exemplaren met status afgevoerd.', old_id;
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
    -- Een exemplaar met reserveringen mag wel op niet-inzetbaar (bijv. kapot); de werklijst meldt de reserveringen.
    insert into public.inventory_units(code,product_id,asset_number,source_status,checked_on,note)
      values(item->>'code',item->>'product_id',item->>'asset_number',item->>'source_status',
             nullif(item->>'checked_on','')::date,item->>'note')
    on conflict(code) do update set asset_number=excluded.asset_number,
      source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note,updated_at=now();
    unit_count := unit_count + 1;
  end loop;
  delete from public.tablet_suitability where true; -- pg_safeupdate eist een WHERE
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

create or replace function public.staff_modify_request(p_request_id uuid, p_product text,
  p_quantity integer, p_start timestamptz, p_end timestamptz, p_staff text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  r public.loan_requests%rowtype;
  old_units uuid[];
  new_units uuid[];
  u uuid;
  old_items jsonb;
  new_items jsonb;
  units_changed boolean;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where id=p_request_id for update;
  if not found then raise exception 'Aanvraag niet gevonden'; end if;
  if r.status not in ('pending','confirmed','issued') then
    raise exception 'Deze reservering kan niet meer worden gewijzigd';
  end if;
  if p_end <= p_start or p_end > p_start + interval '60 days' then
    raise exception 'Ongeldige periode';
  end if;

  select coalesce(array_agg(unit_id order by unit_id), array[]::uuid[]) into old_units
    from public.unit_allocations where request_id=r.id and active;
  select coalesce(jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity) order by product_id),'[]'::jsonb)
    into old_items from public.loan_request_items where request_id=r.id;

  -- Eigen exemplaren tijdelijk vrijgeven, zodat ze opnieuw gekozen kunnen worden.
  update public.unit_allocations set active=false where request_id=r.id and active;

  if r.status='issued' then
    -- Al meegegeven: zelfde exemplaren houden, alleen het inlevermoment verschuift.
    if p_start <> r.pickup_at then raise exception 'Ophaalmoment ligt al vast'; end if;
    foreach u in array old_units loop
      if not public.unit_is_free(u, r.pickup_at, p_end) then
        raise exception 'Niet beschikbaar: een exemplaar is in de nieuwe periode al gereserveerd';
      end if;
    end loop;
    new_units := old_units;
    new_items := old_items;
  else
    if p_quantity is null or p_quantity < 1 or p_quantity > 20 then raise exception 'Ongeldig aantal'; end if;
    if p_start < now() - interval '1 hour' then raise exception 'Ophaalmoment ligt in het verleden'; end if;
    new_items := jsonb_build_array(jsonb_build_object('product_id',p_product,'quantity',p_quantity,'optional_tablet',false));
    -- Probeer eerst de huidige exemplaren te houden (zelfde product en aantal), anders opnieuw kiezen.
    new_units := null;
    if old_items = jsonb_build_array(jsonb_build_object('product_id',p_product,'quantity',p_quantity)) then
      new_units := old_units;
      foreach u in array old_units loop
        if not public.unit_is_free(u, p_start, p_end) or not exists (select 1 from public.inventory_units
            where id=u and source_status='inzetbaar' and not temporarily_blocked) then new_units := null; exit; end if;
      end loop;
    end if;
    if new_units is null then
      new_units := public.pick_loan_units(new_items, p_start, p_end);
    end if;
    if new_units is null then
      raise exception 'Niet beschikbaar: er zijn niet genoeg exemplaren vrij in deze periode';
    end if;
    delete from public.loan_request_items where request_id=r.id;
    insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet)
      values(r.id,p_product,p_quantity,false);
  end if;

  foreach u in array new_units loop
    insert into public.unit_allocations(request_id,unit_id,start_at,end_at)
      values(r.id,u,p_start,p_end);
  end loop;

  select coalesce(array_agg(x order by x), array[]::uuid[]) into new_units from unnest(new_units) x;
  units_changed := new_units is distinct from old_units;

  update public.loan_requests set
    pickup_at=p_start, return_at=p_end,
    -- Andere exemplaren of ander product: opnieuw klaarleggen.
    prepared_at=case when units_changed and status<>'issued' then null else prepared_at end,
    prepared_by=case when units_changed and status<>'issued' then null else prepared_by end,
    pickup_reminder_at=case when p_start<>r.pickup_at then null else pickup_reminder_at end,
    return_reminder_at=case when p_end<>r.return_at then null else return_reminder_at end,
    overdue_notified_at=case when p_end<>r.return_at then null else overdue_notified_at end,
    modified_at=now(), modified_by=p_staff, updated_at=now()
  where id=r.id;

  return jsonb_build_object('code',r.code,'email',r.borrower_email,'name',r.borrower_name,
    'status',r.status,'units_changed',units_changed,
    'old',jsonb_build_object('pickup_at',r.pickup_at,'return_at',r.return_at,'items',old_items),
    'new',jsonb_build_object('pickup_at',p_start,'return_at',p_end,'items',
      (select jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity)) from public.loan_request_items where request_id=r.id)));
end;
$$;
revoke all on function public.staff_modify_request(uuid,text,integer,timestamptz,timestamptz,text) from public, anon, authenticated;
grant execute on function public.staff_modify_request(uuid,text,integer,timestamptz,timestamptz,text) to service_role;
