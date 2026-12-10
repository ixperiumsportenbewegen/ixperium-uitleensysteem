-- Creates an unverified request and its item together. It does not hold inventory.
create or replace function public.pilot_create_request(
  p_code text, p_name text, p_email text, p_start timestamptz, p_end timestamptz,
  p_quantity integer, p_verify_hash text, p_verify_expires_at timestamptz)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_start < now() - interval '1 minute' or p_end <= p_start
     or p_end > p_start + interval '30 days'
     or p_quantity < 1 or p_quantity > 7 then
    raise exception 'Ongeldige aanvraag';
  end if;
  if public.pick_loan_units(jsonb_build_array(jsonb_build_object(
    'product_id','ix-meta-quest-3','quantity',p_quantity,'optional_tablet',false)),
    p_start,p_end) is null then
    raise exception 'Periode niet beschikbaar';
  end if;
  insert into public.loan_requests(code,borrower_name,borrower_email,pickup_at,return_at,
    status,verify_hash,verify_expires_at)
  values(p_code,p_name,p_email,p_start,p_end,'unverified',p_verify_hash,p_verify_expires_at)
  returning id into v_id;
  insert into public.loan_request_items(request_id,product_id,quantity,optional_tablet)
  values(v_id,'ix-meta-quest-3',p_quantity,false);
  return v_id;
end;
$$;
revoke all on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz) from public, anon, authenticated;
grant execute on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz) to service_role;
