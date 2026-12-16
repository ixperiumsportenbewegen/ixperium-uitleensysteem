-- Opschonen en anonimiseren (16-12-2026, akkoord Bart).
-- Elke nacht:
--  * syncregels van pg_cron ouder dan 7 dagen weg (groeiden ~13 MB per week);
--  * verstuurde/mislukte mails (loan_outbox) ouder dan 90 dagen weg;
--  * verlopen inlogsessies, inlogcodes en herstellinks weg;
--  * syncrapporten ouder dan een jaar weg;
--  * reserveringen van een afgesloten kalenderjaar worden vanaf 1 februari geanonimiseerd.
--    Januari blijft vrij voor de jaarrapportage. Voor de rapportage blijven een
--    onleesbare code per lener (HMAC met sleutel in Vault) en het soort lener bewaard.

alter table public.loan_requests
  add column if not exists borrower_hash text,
  add column if not exists borrower_type text,
  add column if not exists anonymized_at timestamptz;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'anonymize_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'anonymize_key',
      'Sleutel om e-mailadressen van leners onomkeerbaar te coderen bij anonimiseren');
  end if;
end $$;

create or replace function public.ixp_anonymize_cutoff(p_now timestamptz default now())
returns timestamptz language sql stable set search_path = '' as $$
  -- In januari: 1 januari vorig jaar. Vanaf 1 februari: 1 januari dit jaar.
  select (date_trunc('year', (p_now at time zone 'Europe/Amsterdam') - interval '1 month'))
         at time zone 'Europe/Amsterdam';
$$;

create or replace function public.ixp_opschonen()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_cutoff timestamptz := public.ixp_anonymize_cutoff();
  v jsonb := '{}'::jsonb;
  n int;
begin
  delete from cron.job_run_details where start_time < now() - interval '7 days';
  get diagnostics n = row_count; v := v || jsonb_build_object('cron_log', n);

  delete from public.loan_outbox where created_at < now() - interval '90 days';
  get diagnostics n = row_count; v := v || jsonb_build_object('mails', n);

  delete from public.staff_sessions where expires_at < now() - interval '1 day';
  get diagnostics n = row_count; v := v || jsonb_build_object('sessies', n);
  delete from public.staff_codes where expires_at < now() - interval '1 day';
  delete from public.staff_password_resets where expires_at < now() - interval '1 day';
  get diagnostics n = row_count; v := v || jsonb_build_object('herstellinks', n);

  delete from public.catalog_sync_runs where created_at < now() - interval '1 year';

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'anonymize_key';
  if v_key is null then raise exception 'anonymize_key ontbreekt in Vault'; end if;

  update public.loan_requests r set
    borrower_hash = case when r.kind = 'loan' and r.borrower_email <> ''
      then encode(extensions.hmac(lower(trim(r.borrower_email)), v_key, 'sha256'), 'hex') end,
    borrower_type = case when r.kind = 'workshop' then 'workshop'
      when r.borrower_email ~* '@student\.han\.nl$' then 'student'
      when r.borrower_email ~* '@han\.nl$' then 'medewerker' else 'overig' end,
    borrower_name = case when r.kind = 'workshop' then r.borrower_name else 'Geanonimiseerd' end,
    borrower_email = '',
    contact_name = null,
    contact_email = null,
    return_note = '',
    staff_note = '',
    personal_hash = null,
    verify_hash = '',
    anonymized_at = now()
  where r.anonymized_at is null
    and r.pickup_at < v_cutoff
    and r.status in ('returned', 'rejected', 'cancelled', 'unavailable', 'unverified');
  get diagnostics n = row_count; v := v || jsonb_build_object('geanonimiseerd', n, 'grens', v_cutoff);

  return v;
end $$;

revoke all on function public.ixp_opschonen() from public, anon, authenticated;
grant execute on function public.ixp_opschonen() to service_role;

select cron.schedule('ixperium-opschonen', '17 3 * * *', $$select public.ixp_opschonen()$$);
