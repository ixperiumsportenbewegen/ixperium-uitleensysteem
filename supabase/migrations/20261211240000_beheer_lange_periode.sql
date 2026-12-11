-- Beheer mag reserveringen plaatsen en wijzigen zonder de leners-limiet van 30 dagen.
-- p_max_days: 30 (standaard, leners) of null (beheer). Technische bovengrens 1830 dagen (5 jaar) tegen typefouten.
drop function if exists public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz);

create or replace function public.pilot_create_request_items(p_code text, p_name text, p_email text,
  p_start timestamptz, p_end timestamptz, p_items jsonb, p_verify_hash text, p_verify_expires_at timestamptz,
  p_max_days integer default 30)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_start < now() - interval '1 minute' or p_end <= p_start
     or p_end > p_start + make_interval(days => least(coalesce(p_max_days, 1830), 1830)) or not public.loan_items_valid(p_items) then
    raise exception 'Ongeldige aanvraag';
  end if;
  if public.pick_loan_units(p_items, p_start, p_end) is null then
    raise exception 'Periode niet beschikbaar';
  end if;
  insert into public.loan_requests(code,borrower_name,borrower_email,pickup_at,return_at,
    status,verify_hash,verify_expires_at)
  values(p_code,p_name,p_email,p_start,p_end,'unverified',p_verify_hash,p_verify_expires_at)
  returning id into v_id;
  insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet,unit_codes)
  select v_id, x->>'product_id', (x->>'quantity')::integer, coalesce((x->>'optional_tablet')::boolean,false),
    case when jsonb_typeof(x->'unit_codes')='array' and jsonb_array_length(x->'unit_codes')>0
      then array(select jsonb_array_elements_text(x->'unit_codes')) end
  from jsonb_array_elements(p_items) x;
  return v_id;
end;
$$;
revoke all on function public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz,integer) from public, anon, authenticated;
grant execute on function public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz,integer) to service_role;

-- Beheer wijzigt een reservering: alle regels en/of de periode. Zelfde gedrag als staff_modify_request,
-- maar met een regellijst. Meegegeven reserveringen: alleen het inlevermoment.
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

  if r.status='issued' then
    if p_start <> r.pickup_at then raise exception 'Ophaalmoment ligt al vast'; end if;
    foreach u in array old_units loop
      if not public.unit_is_free(u, r.pickup_at, p_end) then
        raise exception 'Niet beschikbaar: een exemplaar is in de nieuwe periode al gereserveerd';
      end if;
    end loop;
    new_units := old_units;
    new_items := old_items;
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
    delete from public.loan_request_items where request_id=r.id;
    insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet,unit_codes)
    select r.id, x->>'product_id', (x->>'quantity')::integer, coalesce((x->>'optional_tablet')::boolean,false),
      case when jsonb_typeof(x->'unit_codes')='array' and jsonb_array_length(x->'unit_codes')>0
        then array(select jsonb_array_elements_text(x->'unit_codes')) end
    from jsonb_array_elements(new_items) x;
  end if;

  foreach u in array new_units loop
    insert into public.unit_allocations(request_id,unit_id,start_at,end_at)
      values(r.id,u,p_start,p_end);
  end loop;

  select coalesce(array_agg(x order by x), array[]::uuid[]) into new_units from unnest(new_units) x;
  units_changed := new_units is distinct from old_units;

  update public.loan_requests set
    pickup_at=p_start, return_at=p_end,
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
    'new',jsonb_build_object('pickup_at',p_start,'return_at',p_end,'items',new_items));
end;
$$;
revoke all on function public.staff_modify_request_items(uuid,jsonb,timestamptz,timestamptz,text) from public, anon, authenticated;
grant execute on function public.staff_modify_request_items(uuid,jsonb,timestamptz,timestamptz,text) to service_role;
