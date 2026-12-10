-- Beheerder kan een reservering wijzigen: product, aantal en ophaal-/inlevermoment.
-- Alleen de server (service role) roept deze functie aan.

alter table public.loan_requests
  add column if not exists modified_at timestamptz,
  add column if not exists modified_by text;

-- p_product/p_quantity worden genegeerd voor een reservering die al is meegegeven:
-- dan kan alleen het inlevermoment verschuiven, met dezelfde exemplaren.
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
        if not public.unit_is_free(u, p_start, p_end) then new_units := null; exit; end if;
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
