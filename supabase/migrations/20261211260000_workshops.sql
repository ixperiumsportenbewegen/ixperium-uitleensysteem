-- Workshops: beheer plant materiaal in voor een eigen workshop. Zelfde reservering, maar zonder lener
-- (borrower_name = naam workshop, borrower_email = beheerder die hem inplant) en zonder mails naar een lener.
alter table public.loan_requests add column if not exists kind text not null default 'loan';
alter table public.loan_requests drop constraint if exists loan_requests_kind_check;
alter table public.loan_requests add constraint loan_requests_kind_check check (kind in ('loan','workshop'));
