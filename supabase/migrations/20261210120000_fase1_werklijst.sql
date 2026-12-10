-- Fase 1: werklijst voor de balie, openingstijden en herinneringen.
-- Alleen de server (service role) roept deze functies aan.

alter table public.loan_requests
  add column if not exists prepared_at timestamptz,
  add column if not exists prepared_by text,
  add column if not exists issued_at timestamptz,
  add column if not exists issued_by text,
  add column if not exists returned_at timestamptz,
  add column if not exists returned_by text,
  add column if not exists return_note text not null default '',
  add column if not exists staff_note text not null default '',
  add column if not exists pickup_reminder_at timestamptz,
  add column if not exists return_reminder_at timestamptz,
  add column if not exists overdue_notified_at timestamptz;

create index if not exists loan_requests_status_pickup_idx on public.loan_requests(status, pickup_at);

-- Ophalen en inleveren kan op maandag t/m vrijdag van 09:00 tot 17:00 uur (Nederlandse tijd).
create or replace function public.within_opening_hours(p_at timestamptz)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select extract(isodow from (p_at at time zone 'Europe/Amsterdam')) between 1 and 5
     and (p_at at time zone 'Europe/Amsterdam')::time between time '09:00' and time '17:00';
$$;

create or replace function public.pilot_create_request(p_code text, p_name text, p_email text,
  p_start timestamptz, p_end timestamptz, p_quantity integer, p_verify_hash text, p_verify_expires_at timestamptz)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_start < now() - interval '1 minute' or p_end <= p_start
     or p_end > p_start + interval '30 days'
     or p_quantity < 1 or p_quantity > 7 then
    raise exception 'Ongeldige aanvraag';
  end if;
  if not public.within_opening_hours(p_start) or not public.within_opening_hours(p_end) then
    raise exception 'Buiten openingstijden';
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

-- Na de klik in de mail is een vrije aanvraag direct bevestigd. De menselijke check
-- gebeurt bij het klaarleggen in de werklijst.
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
  update public.loan_requests set status='confirmed', personal_hash=p_personal_hash,
    updated_at=now() where id=request_row.id;
  return jsonb_build_object('status','confirmed','request_id',request_row.id,
    'allocated_count',cardinality(unit_ids));
end;
$$;

-- Alle balie-acties op een aanvraag op één plek.
--   approve    pending   -> confirmed           (oude aanvragen van voor deze versie)
--   prepare    confirmed -> klaargelegd          (prepared_at gezet)
--   unprepare  confirmed -> niet klaargelegd
--   issue      confirmed -> issued
--   return     issued    -> returned            (brillen komen weer vrij)
--   reject     pending/confirmed -> rejected     (brillen komen weer vrij)
create or replace function public.staff_request_action(p_request_id uuid, p_action text,
  p_staff text, p_note text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare r public.loan_requests%rowtype;
declare v_note text := left(coalesce(p_note,''), 1000);
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where id=p_request_id for update;
  if not found then raise exception 'Aanvraag niet gevonden'; end if;

  if p_action='approve' and r.status='pending' then
    update public.loan_requests set status='confirmed', updated_at=now() where id=r.id;
  elsif p_action='prepare' and r.status='confirmed' and r.prepared_at is null then
    update public.loan_requests set prepared_at=now(), prepared_by=p_staff, updated_at=now() where id=r.id;
  elsif p_action='unprepare' and r.status='confirmed' then
    update public.loan_requests set prepared_at=null, prepared_by=null, updated_at=now() where id=r.id;
  elsif p_action='issue' and r.status='confirmed' then
    update public.loan_requests set status='issued', issued_at=now(), issued_by=p_staff,
      prepared_at=coalesce(prepared_at, now()), prepared_by=coalesce(prepared_by, p_staff),
      updated_at=now() where id=r.id;
  elsif p_action='return' and r.status='issued' then
    update public.unit_allocations set active=false where request_id=r.id and active;
    update public.loan_requests set status='returned', returned_at=now(), returned_by=p_staff,
      return_note=v_note, updated_at=now() where id=r.id;
  elsif p_action='reject' and r.status in ('pending','confirmed') then
    update public.unit_allocations set active=false where request_id=r.id and active;
    update public.loan_requests set status='rejected', staff_note=v_note, updated_at=now() where id=r.id;
  else
    raise exception 'Deze actie past niet bij de huidige status';
  end if;

  select * into r from public.loan_requests where id=p_request_id;
  return jsonb_build_object('code',r.code,'email',r.borrower_email,'name',r.borrower_name,
    'status',r.status,'prepared',r.prepared_at is not null,
    'pickup_at',r.pickup_at,'return_at',r.return_at);
end;
$$;

-- Lenener mag annuleren zolang de spullen nog niet zijn meegegeven.
create or replace function public.pilot_cancel(p_personal_hash text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare r public.loan_requests%rowtype;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where personal_hash=p_personal_hash for update;
  if not found or r.status not in ('pending','confirmed') then
    raise exception 'Aanvraag kan niet worden geannuleerd';
  end if;
  update public.unit_allocations set active=false where request_id=r.id and active;
  update public.loan_requests set status='cancelled',updated_at=now() where id=r.id;
  return jsonb_build_object('code',r.code,'status','cancelled','prepared',r.prepared_at is not null,
    'name',r.borrower_name,'pickup_at',r.pickup_at);
end;
$$;

revoke all on function public.within_opening_hours(timestamptz) from public, anon, authenticated;
revoke all on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz) from public, anon, authenticated;
revoke all on function public.reserve_verified_request(text,text) from public, anon, authenticated;
revoke all on function public.staff_request_action(uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.pilot_cancel(text) from public, anon, authenticated;
grant execute on function public.within_opening_hours(timestamptz) to service_role;
grant execute on function public.pilot_create_request(text,text,text,timestamptz,timestamptz,integer,text,timestamptz) to service_role;
grant execute on function public.reserve_verified_request(text,text) to service_role;
grant execute on function public.staff_request_action(uuid,text,text,text) to service_role;
grant execute on function public.pilot_cancel(text) to service_role;
