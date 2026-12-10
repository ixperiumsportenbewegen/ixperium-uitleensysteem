-- Atomic actions for the closed Quest 3 pilot. Server-side service role only.
alter table public.staff_codes add column if not exists attempts integer not null default 0;
alter table public.staff_codes add column if not exists requested_at timestamptz not null default now();

create or replace function public.pilot_staff_decide(p_request_id uuid, p_action text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare r public.loan_requests%rowtype;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where id=p_request_id for update;
  if not found or r.status <> 'pending' or p_action not in ('approve','reject') then
    raise exception 'Aanvraag kan niet worden beoordeeld';
  end if;
  if p_action='reject' then
    update public.unit_allocations set active=false where request_id=r.id and active;
    update public.loan_requests set status='rejected',updated_at=now() where id=r.id;
  else
    update public.loan_requests set status='confirmed',updated_at=now() where id=r.id;
  end if;
  return jsonb_build_object('code',r.code,'email',r.borrower_email,
    'status',case when p_action='approve' then 'confirmed' else 'rejected' end);
end;
$$;
revoke all on function public.pilot_staff_decide(uuid,text) from public, anon, authenticated;
grant execute on function public.pilot_staff_decide(uuid,text) to service_role;

create or replace function public.pilot_cancel(p_personal_hash text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare r public.loan_requests%rowtype;
begin
  perform pg_advisory_xact_lock(1984310);
  select * into r from public.loan_requests where personal_hash=p_personal_hash for update;
  if not found or r.status not in ('pending','confirmed') then
    raise exception 'Aanvraag kan niet worden geannuleerd';
  end if;
  update public.unit_allocations set active=false where request_id=r.id and active;
  update public.loan_requests set status='cancelled',updated_at=now() where id=r.id;
  return jsonb_build_object('code',r.code,'status','cancelled');
end;
$$;
revoke all on function public.pilot_cancel(text) from public, anon, authenticated;
grant execute on function public.pilot_cancel(text) to service_role;
