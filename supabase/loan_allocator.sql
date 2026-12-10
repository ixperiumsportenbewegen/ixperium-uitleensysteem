-- Transactional allocation for verified requests. Called only from a trusted API.
create or replace function public.unit_is_free(p_unit uuid, p_start timestamptz, p_end timestamptz)
returns boolean language sql stable security invoker set search_path = public, pg_temp as $$
  select not exists (
    select 1 from public.unit_allocations a
    join public.loan_requests r on r.id = a.request_id
    where a.unit_id = p_unit and a.active
      and a.start_at < p_end
      and (case when r.status = 'issued' and a.end_at < now()
                then 'infinity'::timestamptz else a.end_at end) > p_start
  );
$$;
revoke all on function public.unit_is_free(uuid,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.unit_is_free(uuid,timestamptz,timestamptz) to service_role;

create or replace function public.pick_loan_units(p_items jsonb, p_start timestamptz, p_end timestamptz)
returns uuid[] language plpgsql security invoker set search_path = public, pg_temp as $$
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
      where id = pid and inventory_checked and catalog_visible and content_approved;
    if mode is null then return null; end if;
    if pid = 'ix-ipad' then
      for chosen_count in 1..qty loop required_tablets := array_append(required_tablets, null::text); end loop;
      continue;
    end if;
    chosen_count := 0;
    for chosen_id in
      select u.id from public.inventory_units u
      where u.product_id = pid and u.source_status = 'inzetbaar'
        and not u.temporarily_blocked and not (u.id = any(selected_units))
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
    if not exists (select 1 from public.catalog_products where id='ix-ipad' and inventory_checked) then
      return null;
    end if;
    with recursive choices(step, ids) as (
      select 0, array[]::uuid[]
      union all
      select c.step + 1, c.ids || u.id
      from choices c
      join public.inventory_units u on u.product_id='ix-ipad'
        and u.source_status='inzetbaar' and not u.temporarily_blocked
        and not (u.id = any(c.ids))
        and public.unit_is_free(u.id,p_start,p_end)
        and (required_tablets[c.step+1] is null or exists (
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
revoke all on function public.pick_loan_units(jsonb,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.pick_loan_units(jsonb,timestamptz,timestamptz) to service_role;

create or replace function public.reserve_verified_request(p_verify_hash text, p_personal_hash text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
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
    'quantity',quantity,'optional_tablet',optional_tablet)),'[]'::jsonb)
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
  update public.loan_requests set status='pending', personal_hash=p_personal_hash,
    updated_at=now() where id=request_row.id;
  return jsonb_build_object('status','pending','request_id',request_row.id,
    'allocated_count',cardinality(unit_ids));
end;
$$;
revoke all on function public.reserve_verified_request(text,text) from public, anon, authenticated;
grant execute on function public.reserve_verified_request(text,text) to service_role;

create index if not exists loan_request_items_product_idx on public.loan_request_items(product_id);
create index if not exists tablet_suitability_product_idx on public.tablet_suitability(product_id);
create index if not exists staff_sessions_email_idx on public.staff_sessions(email);
