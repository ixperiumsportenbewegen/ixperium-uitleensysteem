-- Herinneringen aan het team (16-12-2026, verzoek Bart).
-- 5 minuten na het ophaalmoment: mail 'klik op Meegeven' als de reservering nog niet is meegegeven.
-- 5 minuten na het inlevermoment: mail 'klik op Innemen' als het materiaal nog niet is ingenomen.
-- Geldt voor leningen en externe workshops (workshops in het iXperium hebben geen meegeven/innemen).
-- Elke herinnering gaat één keer per ophaal- of inlevermoment. Wordt het moment via Wijzigen
-- verschoven, dan telt het nieuwe moment opnieuw (herinnerd_at < moment).
--
-- pg_cron kijkt elke minuut in de database of er iets te herinneren is. Alleen dan roept hij
-- /api/cron/daily?run=beheer aan (met geheim uit Vault), die de mails verstuurt.

alter table public.loan_requests
  add column if not exists staff_pickup_reminded_at timestamptz,
  add column if not exists staff_return_reminded_at timestamptz;

-- Bestaande reserveringen waarvan het moment al voorbij is: niet alsnog herinneren.
update public.loan_requests set staff_pickup_reminded_at = now()
  where status = 'confirmed' and pickup_at < now() and staff_pickup_reminded_at is null;
update public.loan_requests set staff_return_reminded_at = now()
  where status = 'issued' and return_at < now() and staff_return_reminded_at is null;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'staff_reminder_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'staff_reminder_secret',
      'Geheim waarmee pg_cron de herinneringen voor het team aanroept op Vercel');
  end if;
end $$;

create or replace function public.staff_reminder_secret_matches(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_secret) >= 32 and exists (
    select 1 from vault.decrypted_secrets where name = 'staff_reminder_secret' and decrypted_secret = p_secret), false);
$$;
revoke all on function public.staff_reminder_secret_matches(text) from public, anon, authenticated;
grant execute on function public.staff_reminder_secret_matches(text) to service_role;

-- Welke reserveringen hebben nu een herinnering nodig?
create or replace function public.ixp_staff_reminders_due(p_now timestamptz default now())
returns table(id uuid, soort text) language sql stable security definer set search_path = '' as $$
  select r.id, 'meegeven'::text from public.loan_requests r
   where r.status = 'confirmed'
     and (r.kind = 'loan' or (r.kind = 'workshop' and coalesce(r.workshop_location, '') <> 'ixperium'))
     and r.pickup_at <= p_now - interval '5 minutes'
     and r.pickup_at > p_now - interval '7 days'
     and (r.staff_pickup_reminded_at is null or r.staff_pickup_reminded_at < r.pickup_at)
  union all
  select r.id, 'innemen'::text from public.loan_requests r
   where r.status = 'issued'
     and (r.kind = 'loan' or (r.kind = 'workshop' and coalesce(r.workshop_location, '') <> 'ixperium'))
     and r.return_at <= p_now - interval '5 minutes'
     and r.return_at > p_now - interval '7 days'
     and (r.staff_return_reminded_at is null or r.staff_return_reminded_at < r.return_at);
$$;
revoke all on function public.ixp_staff_reminders_due(timestamptz) from public, anon, authenticated;
grant execute on function public.ixp_staff_reminders_due(timestamptz) to service_role;

-- Claimt de openstaande herinneringen in één keer (zet herinnerd_at), zodat een tweede aanroep
-- die tegelijk loopt dezelfde mail niet nog eens stuurt. Mislukt de mail, dan staat hij als
-- 'failed' in loan_outbox (zichtbaar in beheer) en wordt hij niet steeds opnieuw geprobeerd.
create or replace function public.ixp_claim_staff_reminders()
returns table(id uuid, soort text) language plpgsql security definer set search_path = '' as $$
begin
  return query
  with due as (select d.id, d.soort from public.ixp_staff_reminders_due() d),
  p as (update public.loan_requests r set staff_pickup_reminded_at = now()
          from due where due.id = r.id and due.soort = 'meegeven' returning r.id),
  i as (update public.loan_requests r set staff_return_reminded_at = now()
          from due where due.id = r.id and due.soort = 'innemen' returning r.id)
  select p.id, 'meegeven'::text from p
  union all
  select i.id, 'innemen'::text from i;
end $$;
revoke all on function public.ixp_claim_staff_reminders() from public, anon, authenticated;
grant execute on function public.ixp_claim_staff_reminders() to service_role;

create or replace function public.ixp_staff_reminders_ping()
returns void language plpgsql security definer set search_path = '' as $$
declare v_secret text;
begin
  if not exists (select 1 from public.ixp_staff_reminders_due()) then return; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'staff_reminder_secret';
  if v_secret is null then return; end if;
  perform net.http_post(
    url := 'https://ixperium-uitleen-proef.vercel.app/api/cron/daily?run=beheer',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminder-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end $$;
revoke all on function public.ixp_staff_reminders_ping() from public, anon, authenticated;

-- Het cron-job wordt pas ingepland nadat de nieuwe Vercel-versie live staat (aparte stap):
-- select cron.schedule('ixperium-beheer-herinneringen', '* * * * *', 'select public.ixp_staff_reminders_ping()');
