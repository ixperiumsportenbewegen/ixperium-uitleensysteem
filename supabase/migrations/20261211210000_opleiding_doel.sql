-- Opleiding of doel van een uitlening (optioneel), voor de jaarrapportage.
alter table public.loan_requests add column if not exists purpose text;
