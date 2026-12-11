-- Exemplaar kiezen: per exemplaar apps/licenties (blad Exemplaren kolom G) en een lener kan
-- specifieke exemplaren kiezen (bijv. een Quest-bril met bepaalde apps). Zonder keuze kiest het systeem.

alter table public.inventory_units add column if not exists apps text not null default '';
alter table public.loan_request_items add column if not exists unit_codes text[];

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
    insert into public.inventory_units(code,product_id,asset_number,source_status,checked_on,note,apps)
      values(item->>'code',item->>'product_id',item->>'asset_number',item->>'source_status',
             nullif(item->>'checked_on','')::date,item->>'note',coalesce(item->>'apps',''))
    on conflict(code) do update set asset_number=excluded.asset_number,
      source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note,
      apps=excluded.apps,updated_at=now();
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
    select id into uid from public.inventory_units where code=item->>'code' and product_id in (select id from public.catalog_products where category_id='tablets');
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



create or replace function public.pick_loan_units(p_items jsonb, p_start timestamptz, p_end timestamptz)
returns uuid[] language plpgsql set search_path = public, pg_temp as $$
declare
  item jsonb;
  pid text;
  qty integer;
  chosen_count integer;
  chosen_id uuid;
  mode text;
  required_tablets text[] := array[]::text[];
  selected_units uuid[] := array[]::uuid[];
  tablet_units uuid[];
  total_quantity integer := 0;
  wanted text[];
begin
  if p_end <= p_start or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Ongeldige leenperiode of materialen';
  end if;
  for item in select * from jsonb_array_elements(p_items) loop
    pid := item->>'product_id';
    qty := (item->>'quantity')::integer;
    if qty is null or qty < 1 or qty > 20 then raise exception 'Ongeldig aantal'; end if;
    total_quantity := total_quantity + qty;
    if total_quantity > 20 then raise exception 'Te veel materialen in één aanvraag'; end if;
    select tablet_mode into mode from public.catalog_products
      where id = pid and catalog_visible and content_approved;
    if mode is null then return null; end if;
    if pid = 'ix-ipad' then
      for chosen_count in 1..qty loop required_tablets := array_append(required_tablets, null::text); end loop;
      continue;
    end if;
    chosen_count := 0;
    wanted := null;
    if jsonb_typeof(item->'unit_codes') = 'array' and jsonb_array_length(item->'unit_codes') > 0 then
      select array_agg(distinct x) into wanted from jsonb_array_elements_text(item->'unit_codes') x;
      if cardinality(wanted) <> qty then return null; end if;
    end if;
    for chosen_id in
      select u.id from public.inventory_units u
      where u.product_id = pid and u.source_status = 'inzetbaar'
        and not u.temporarily_blocked and not (u.id = any(selected_units))
        and (wanted is null or u.code = any(wanted))
        and public.unit_is_free(u.id,p_start,p_end)
      order by u.code limit qty
    loop
      selected_units := array_append(selected_units, chosen_id);
      chosen_count := chosen_count + 1;
    end loop;
    if chosen_count < qty then return null; end if;
    if mode = 'required' or (mode = 'optional' and coalesce((item->>'optional_tablet')::boolean,false)) then
      for chosen_count in 1..qty loop required_tablets := array_append(required_tablets, pid); end loop;
    end if;
  end loop;

  if cardinality(required_tablets) > 0 then
    with recursive choices(step, ids) as (
      select 0, array[]::uuid[]
      union all
      select c.step + 1, c.ids || u.id
      from choices c
      join public.inventory_units u on u.product_id in (select id from public.catalog_products where category_id='tablets')
        and u.source_status='inzetbaar' and not u.temporarily_blocked
        and not (u.id = any(c.ids)) and not (u.id = any(selected_units))
        and public.unit_is_free(u.id,p_start,p_end)
        -- Staat het product op het blad Tabletgeschiktheid, dan alleen die iPads (app/licentie ok en geldig).
        -- Staat het er niet op, dan is elke inzetbare iPad goed.
        and (((required_tablets[c.step+1] is null
            or not exists (select 1 from public.tablet_suitability t0 where t0.product_id=required_tablets[c.step+1]))
          and u.product_id='ix-ipad')
          or exists (
          select 1 from public.tablet_suitability t
          where t.unit_id=u.id and t.product_id=required_tablets[c.step+1]
            and t.app_ok and t.license_ok
            and (t.expires_on is null or t.expires_on >= (p_end at time zone 'Europe/Amsterdam')::date)
        ))
      where c.step < cardinality(required_tablets)
    )
    select ids into tablet_units from choices
      where step=cardinality(required_tablets) limit 1;
    if tablet_units is null then return null; end if;
    selected_units := selected_units || tablet_units;
  end if;
  return selected_units;
end;
$$;


drop function if exists public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz,text,boolean);
create or replace function public.pilot_create_request(p_code text, p_name text, p_email text, p_start timestamptz,
  p_end timestamptz, p_quantity integer, p_verify_hash text, p_verify_expires_at timestamptz, p_product text,
  p_optional_tablet boolean default false, p_unit_codes text[] default null)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid; v_codes text[];
begin
  if p_start < now() - interval '1 minute' or p_end <= p_start
     or p_end > p_start + interval '30 days'
     or p_quantity < 1 or p_quantity > 20 then
    raise exception 'Ongeldige aanvraag';
  end if;
  v_codes := case when cardinality(p_unit_codes) > 0 then p_unit_codes end;
  if public.pick_loan_units(jsonb_build_array(jsonb_build_object(
    'product_id',p_product,'quantity',p_quantity,'optional_tablet',coalesce(p_optional_tablet,false),
    'unit_codes',to_jsonb(v_codes))), p_start,p_end) is null then
    raise exception 'Periode niet beschikbaar';
  end if;
  insert into public.loan_requests(code,borrower_name,borrower_email,pickup_at,return_at,
    status,verify_hash,verify_expires_at)
  values(p_code,p_name,p_email,p_start,p_end,'unverified',p_verify_hash,p_verify_expires_at)
  returning id into v_id;
  insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet,unit_codes)
  values(v_id,p_product,p_quantity,coalesce(p_optional_tablet,false),v_codes);
  return v_id;
end;
$$;
revoke all on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz,text,boolean,text[]) from public, anon, authenticated;
grant execute on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz,text,boolean,text[]) to service_role;

create or replace function public.reserve_verified_request(p_verify_hash text, p_personal_hash text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  request_row public.loan_requests%rowtype;
  item_list jsonb;
  unit_ids uuid[];
  unit_id uuid;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into request_row from public.loan_requests
    where verify_hash=p_verify_hash for update;
  if not found or request_row.verify_expires_at < now() or request_row.status <> 'unverified' then
    raise exception 'Aanvraaglink is ongeldig of verlopen';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('product_id',product_id,
    'quantity',quantity,'optional_tablet',optional_tablet,'unit_codes',to_jsonb(unit_codes))),'[]'::jsonb)
    into item_list from public.loan_request_items where request_id=request_row.id;
  unit_ids := public.pick_loan_units(item_list,request_row.pickup_at,request_row.return_at);
  if unit_ids is null then
    update public.loan_requests set status='unavailable', personal_hash=p_personal_hash,
      updated_at=now() where id=request_row.id;
    return jsonb_build_object('status','unavailable','request_id',request_row.id);
  end if;
  foreach unit_id in array unit_ids loop
    insert into public.unit_allocations(request_id,unit_id,start_at,end_at)
      values(request_row.id,unit_id,request_row.pickup_at,request_row.return_at);
  end loop;
  update public.loan_requests set status='confirmed', personal_hash=p_personal_hash,
    updated_at=now() where id=request_row.id;
  return jsonb_build_object('status','confirmed','request_id',request_row.id,
    'allocated_count',cardinality(unit_ids));
end;
$$;
