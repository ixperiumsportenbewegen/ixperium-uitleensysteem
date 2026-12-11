-- Beheer mag een ophaalmoment in het verleden kiezen (materiaal is al mee); het inlevermoment moet in de toekomst liggen.
-- Leners: ongewijzigd (p_allow_past standaard false).
drop function if exists public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz,integer);

create or replace function public.pilot_create_request_items(p_code text, p_name text, p_email text,
  p_start timestamptz, p_end timestamptz, p_items jsonb, p_verify_hash text, p_verify_expires_at timestamptz,
  p_max_days integer default 30, p_allow_past boolean default false)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if (case when p_allow_past then p_end <= now() else p_start < now() - interval '1 minute' end) or p_end <= p_start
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
revoke all on function public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz,integer,boolean) from public, anon, authenticated;
grant execute on function public.pilot_create_request_items(text,text,text,timestamptz,timestamptz,jsonb,text,timestamptz,integer,boolean) to service_role;

-- Beheer wijzigt een reservering: alle regels en/of de periode. Zelfde gedrag als staff_modify_request,
-- maar met een regellijst. Meegegeven reserveringen: alleen het inlevermoment.
