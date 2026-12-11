-- Reservering geplaatst door beheer namens een lener: wie het deed (null = lener zelf).
alter table public.loan_requests add column if not exists created_by text;
