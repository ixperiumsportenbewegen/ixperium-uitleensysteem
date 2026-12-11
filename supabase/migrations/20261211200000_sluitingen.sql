-- Sluitingsperiodes (vakantie, studiedag): dan kan er niets worden opgehaald of ingeleverd.
-- Het weekend en de openingstijden (ma-vr 9:00-17:00) blijven daarnaast gewoon gelden.
create table if not exists public.closures (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  created_by text,
  created_at timestamptz not null default now(),
  constraint closures_period check (ends_at > starts_at)
);
alter table public.closures enable row level security;
revoke all on public.closures from public, anon, authenticated;
grant select, insert, update, delete on public.closures to service_role;

-- Werklijst: reservering bewust laten staan ondanks sluiting.
alter table public.loan_requests add column if not exists closure_ack_at timestamptz;
alter table public.loan_requests add column if not exists closure_ack_by text;

create or replace function public.within_opening_hours(p_at timestamptz)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select extract(isodow from (p_at at time zone 'Europe/Amsterdam')) between 1 and 5
     and (p_at at time zone 'Europe/Amsterdam')::time between time '09:00' and time '17:00'
     and not exists (select 1 from public.closures c where p_at >= c.starts_at and p_at < c.ends_at);
$$;
