-- Workshop: plek (in het iXperium of extern) en een collega als contactpersoon.
--   workshop_location 'ixperium' = in het iXperium Sport en Bewegen: geen klaarleggen of meegeven,
--                                  na bevestigd volgt alleen nog Afronden.
--   workshop_location 'extern'   = op een andere plek: gewone flow (klaarleggen, meegeven, innemen)
--                                  en de beheerder moet aan vervoer denken.
--   null                         = oudere workshop zonder keuze: gewone flow.
alter table public.loan_requests add column if not exists workshop_location text;
alter table public.loan_requests add column if not exists workshop_place text;
alter table public.loan_requests add column if not exists contact_name text;
alter table public.loan_requests add column if not exists contact_email text;
do $$ begin
  alter table public.loan_requests
    add constraint loan_requests_workshop_location_check check (workshop_location in ('ixperium','extern'));
exception when duplicate_object then null; end $$;

-- Nieuwe actie complete (Afronden): workshop in het iXperium van bevestigd direct naar afgerond.
-- Klaarleggen en meegeven kunnen bij zo'n workshop niet.
create or replace function public.staff_request_action(p_request_id uuid, p_action text,
  p_staff text, p_note text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare r public.loan_requests%rowtype;
declare v_note text := left(coalesce(p_note,''), 1000);
declare v_inhouse boolean;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where id=p_request_id for update;
  if not found then raise exception 'Aanvraag niet gevonden'; end if;
  v_inhouse := r.kind='workshop' and r.workshop_location='ixperium';

  if p_action='approve' and r.status='pending' then
    update public.loan_requests set status='confirmed', updated_at=now() where id=r.id;
  elsif p_action='prepare' and r.status='confirmed' and r.prepared_at is null and not v_inhouse then
    update public.loan_requests set prepared_at=now(), prepared_by=p_staff, updated_at=now() where id=r.id;
  elsif p_action='unprepare' and r.status='confirmed' then
    update public.loan_requests set prepared_at=null, prepared_by=null, updated_at=now() where id=r.id;
  elsif p_action='issue' and r.status='confirmed' and not v_inhouse then
    update public.loan_requests set status='issued', issued_at=now(), issued_by=p_staff,
      prepared_at=coalesce(prepared_at, now()), prepared_by=coalesce(prepared_by, p_staff),
      updated_at=now() where id=r.id;
  elsif p_action='return' and r.status='issued' then
    update public.unit_allocations set active=false where request_id=r.id and active;
    update public.loan_requests set status='returned', returned_at=now(), returned_by=p_staff,
      return_note=v_note, updated_at=now() where id=r.id;
  elsif p_action='complete' and r.status='confirmed' and v_inhouse then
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
revoke all on function public.staff_request_action(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.staff_request_action(uuid,text,text,text) to service_role;
