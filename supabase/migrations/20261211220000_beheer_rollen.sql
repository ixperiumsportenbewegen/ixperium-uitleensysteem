-- Meerdere beheeraccounts met een rol: beheerder (alles) of stagiair (alleen werklijst).
alter table public.staff_allowed add column if not exists role text not null default 'beheerder';
alter table public.staff_allowed drop constraint if exists staff_allowed_role_check;
alter table public.staff_allowed add constraint staff_allowed_role_check check (role in ('beheerder','stagiair'));
alter table public.staff_allowed add column if not exists name text;
alter table public.staff_allowed add column if not exists created_at timestamptz not null default now();
alter table public.staff_allowed add column if not exists created_by text;
-- Account verwijderen ruimt sessies en codes mee op.
alter table public.staff_sessions drop constraint if exists staff_sessions_email_fkey;
alter table public.staff_sessions add constraint staff_sessions_email_fkey foreign key (email) references public.staff_allowed(email) on delete cascade;
alter table public.staff_codes drop constraint if exists staff_codes_email_fkey;
alter table public.staff_codes add constraint staff_codes_email_fkey foreign key (email) references public.staff_allowed(email) on delete cascade;
