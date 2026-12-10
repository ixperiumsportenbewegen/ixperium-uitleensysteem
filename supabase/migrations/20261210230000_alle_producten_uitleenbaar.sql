-- Alle producten met inzetbare exemplaren zijn boekbaar (niet meer alleen Meta Quest 3).
-- Boekbaar = zichtbaar + goedgekeurd in de catalogus en een vrij exemplaar met status inzetbaar.
-- De productvlag inventory_checked telt niet meer: de status en controledatum per exemplaar zijn de check.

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

-- Nieuwe variant met product; de oude (alleen Quest) blijft bestaan tot de nieuwe site live staat.
create or replace function public.pilot_create_request(
  p_code text, p_name text, p_email text, p_start timestamptz, p_end timestamptz,
  p_quantity integer, p_verify_hash text, p_verify_expires_at timestamptz,
  p_product text, p_optional_tablet boolean default false)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_start < now() - interval '1 minute' or p_end <= p_start
     or p_end > p_start + interval '30 days'
     or p_quantity < 1 or p_quantity > 20 then
    raise exception 'Ongeldige aanvraag';
  end if;
  if public.pick_loan_units(jsonb_build_array(jsonb_build_object(
    'product_id',p_product,'quantity',p_quantity,'optional_tablet',coalesce(p_optional_tablet,false))),
    p_start,p_end) is null then
    raise exception 'Periode niet beschikbaar';
  end if;
  insert into public.loan_requests(code,borrower_name,borrower_email,pickup_at,return_at,
    status,verify_hash,verify_expires_at)
  values(p_code,p_name,p_email,p_start,p_end,'unverified',p_verify_hash,p_verify_expires_at)
  returning id into v_id;
  insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet)
  values(v_id,p_product,p_quantity,coalesce(p_optional_tablet,false));
  return v_id;
end;
$$;
revoke all on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz,text,boolean) from public, anon, authenticated;
grant execute on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz,text,boolean) to service_role;
