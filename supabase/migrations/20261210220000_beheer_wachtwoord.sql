-- Beheer inloggen met wachtwoord + wachtwoord vergeten (herstellink per mail).
alter table public.staff_allowed add column if not exists password_hash text;
alter table public.staff_allowed add column if not exists password_set_at timestamptz;
alter table public.staff_allowed add column if not exists failed_logins integer not null default 0;
alter table public.staff_allowed add column if not exists locked_until timestamptz;

create table if not exists public.staff_password_resets (
  token_hash text primary key,
  email text not null references public.staff_allowed(email) on delete cascade,
  expires_at timestamptz not null,
  requested_at timestamptz not null default now()
);
create index if not exists staff_password_resets_email_idx on public.staff_password_resets(email);
alter table public.staff_password_resets enable row level security;
revoke all on public.staff_password_resets from anon, authenticated;
grant select, insert, update, delete on public.staff_password_resets to service_role;
