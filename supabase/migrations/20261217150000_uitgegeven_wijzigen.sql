-- Beheer kan ook een reservering wijzigen die al is meegegeven: producten, aantallen, iPad en
-- exemplaren (bijv. een exemplaar wisselen). Het ophaalmoment blijft vast.
--
-- pick_loan_units krijgt een optionele lijst p_keep: exemplaren die de lener nu al heeft.
-- Die gaan voor bij het kiezen (zodat er niet ongemerkt een ander exemplaar wordt gekozen dan
-- wat de lener in handen heeft) en mogen ook gekozen worden als ze inmiddels niet inzetbaar zijn.
drop function if exists public.pick_loan_units(jsonb,timestamptz,timestamptz);

create or replace function public.pick_loan_units(p_items jsonb, p_start timestamptz, p_end timestamptz,
  p_keep uuid[] default null)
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
  keep uuid[] := coalesce(p_keep, array[]::uuid[]);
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
      where u.product_id = pid
        and ((u.source_status = 'inzetbaar' and not u.temporarily_blocked) or u.id = any(keep))
        and not (u.id = any(selected_units))
        and (wanted is null or u.code = any(wanted))
        and public.unit_is_free(u.id,p_start,p_end)
      order by (u.id = any(keep)) desc, u.code limit qty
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
        and ((u.source_status='inzetbaar' and not u.temporarily_blocked) or u.id = any(keep))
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
    -- Bij voorkeur de tablets die de lener al heeft.
    select ids into tablet_units from choices
      where step=cardinality(required_tablets)
      order by (select count(*) from unnest(ids) i where i = any(keep)) desc limit 1;
    if tablet_units is null then return null; end if;
    selected_units := selected_units || tablet_units;
  end if;
  return selected_units;
end;
$$;
revoke all on function public.pick_loan_units(jsonb,timestamptz,timestamptz,uuid[]) from public, anon, authenticated;
grant execute on function public.pick_loan_units(jsonb,timestamptz,timestamptz,uuid[]) to service_role;

-- Wijzigen door beheer. Nieuw: bij een meegegeven reservering mogen ook de regels en exemplaren veranderen.
-- Exemplaren die terugkomen worden vrijgegeven; nieuwe exemplaren moeten vanaf nu tot het inlevermoment vrij zijn.
create or replace function public.staff_modify_request_items(p_request_id uuid, p_items jsonb,
  p_start timestamptz, p_end timestamptz, p_staff text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  r public.loan_requests%rowtype;
  old_units uuid[];
  new_units uuid[];
  u uuid;
  old_items jsonb;
  new_items jsonb;
  units_changed boolean;
  old_codes jsonb;
  new_codes jsonb;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where id=p_request_id for update;
  if not found then raise exception 'Aanvraag niet gevonden'; end if;
  if r.status not in ('pending','confirmed','issued') then
    raise exception 'Deze reservering kan niet meer worden gewijzigd';
  end if;
  if p_end <= p_start or p_end > p_start + interval '1830 days' then
    raise exception 'Ongeldige periode';
  end if;

  select coalesce(array_agg(unit_id order by unit_id), array[]::uuid[]) into old_units
    from public.unit_allocations where request_id=r.id and active;
  select public.loan_items_key(coalesce(jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity,
      'optional_tablet',optional_tablet,'unit_codes',to_jsonb(unit_codes))),'[]'::jsonb))
    into old_items from public.loan_request_items where request_id=r.id;

  update public.unit_allocations set active=false where request_id=r.id and active;

  if r.status='issued' and (p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0) then
    -- Alleen het inlevermoment (zoals voorheen).
    if p_start <> r.pickup_at then raise exception 'Ophaalmoment ligt al vast'; end if;
    foreach u in array old_units loop
      if not public.unit_is_free(u, r.pickup_at, p_end) then
        raise exception 'Niet beschikbaar: een exemplaar is in de nieuwe periode al gereserveerd';
      end if;
    end loop;
    new_units := old_units;
    new_items := old_items;
  elsif r.status='issued' then
    -- Meegegeven: regels en exemplaren aanpassen. Wat de lener al heeft gaat voor; alleen vanaf nu moet het vrij zijn.
    if p_start <> r.pickup_at then raise exception 'Ophaalmoment ligt al vast'; end if;
    if p_end <= now() then raise exception 'Kies een inlevermoment in de toekomst'; end if;
    if not public.loan_items_valid(p_items) then raise exception 'Ongeldige regels'; end if;
    new_items := public.loan_items_key(p_items);
    new_units := public.pick_loan_units(new_items, greatest(now(), r.pickup_at), p_end, old_units);
    if new_units is null then
      raise exception 'Niet beschikbaar: er zijn niet genoeg exemplaren vrij tot het inlevermoment';
    end if;
  else
    if not public.loan_items_valid(p_items) then raise exception 'Ongeldige regels'; end if;
    if p_start < now() - interval '1 hour' then raise exception 'Ophaalmoment ligt in het verleden'; end if;
    new_items := public.loan_items_key(p_items);
    new_units := null;
    -- Zelfde regels: probeer de huidige exemplaren te houden.
    if new_items = old_items then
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
  end if;

  if new_items is distinct from old_items then
    delete from public.loan_request_items where request_id=r.id;
    insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet,unit_codes)
    select r.id, x->>'product_id', (x->>'quantity')::integer, coalesce((x->>'optional_tablet')::boolean,false),
      case when jsonb_typeof(x->'unit_codes')='array' and jsonb_array_length(x->'unit_codes')>0
        then array(select jsonb_array_elements_text(x->'unit_codes')) end
    from jsonb_array_elements(new_items) x;
  end if;

  -- Ook bij meegegeven reserveringen begint de toewijzing op het ophaalmoment, zodat rapportage en
  -- geschiedenis per reservering kloppen. Teruggekomen exemplaren houden hun oude (inactieve) regel.
  foreach u in array new_units loop
    insert into public.unit_allocations(request_id,unit_id,start_at,end_at)
      values(r.id,u,p_start,p_end);
  end loop;

  select coalesce(array_agg(x order by x), array[]::uuid[]) into new_units from unnest(new_units) x;
  units_changed := new_units is distinct from old_units;
  select coalesce(jsonb_agg(jsonb_build_object('code',code,'product_id',product_id) order by code), '[]'::jsonb)
    into old_codes from public.inventory_units where id = any(old_units);
  select coalesce(jsonb_agg(jsonb_build_object('code',code,'product_id',product_id) order by code), '[]'::jsonb)
    into new_codes from public.inventory_units where id = any(new_units);

  update public.loan_requests set
    pickup_at=p_start, return_at=p_end,
    prepared_at=case when units_changed and status<>'issued' then null else prepared_at end,
    prepared_by=case when units_changed and status<>'issued' then null else prepared_by end,
    pickup_reminder_at=case when p_start<>r.pickup_at then null else pickup_reminder_at end,
    return_reminder_at=case when p_end<>r.return_at then null else return_reminder_at end,
    overdue_notified_at=case when p_end<>r.return_at then null else overdue_notified_at end,
    -- Nieuwe exemplaren meegegeven: een eerdere 'laten staan' bij een niet-inzetbaar exemplaar vervalt.
    unit_issue_ack_at=case when units_changed then null else unit_issue_ack_at end,
    unit_issue_ack_by=case when units_changed then null else unit_issue_ack_by end,
    modified_at=now(), modified_by=p_staff, updated_at=now()
  where id=r.id;

  return jsonb_build_object('code',r.code,'email',r.borrower_email,'name',r.borrower_name,
    'status',r.status,'units_changed',units_changed,
    'old',jsonb_build_object('pickup_at',r.pickup_at,'return_at',r.return_at,'items',old_items,'units',old_codes),
    'new',jsonb_build_object('pickup_at',p_start,'return_at',p_end,'items',new_items,'units',new_codes));
end;
$$;
revoke all on function public.staff_modify_request_items(uuid,jsonb,timestamptz,timestamptz,text) from public, anon, authenticated;
grant execute on function public.staff_modify_request_items(uuid,jsonb,timestamptz,timestamptz,text) to service_role;
