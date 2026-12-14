-- Ophaal- en inleverplek per reservering. Standaard de iXperium Playground; de beheerder kan bij
-- Klaargelegd kiezen voor de Algemene Receptie van de Academie Sport en Bewegen.
alter table public.loan_requests
  add column if not exists location text not null default 'playground';
do $$ begin
  alter table public.loan_requests
    add constraint loan_requests_location_check check (location in ('playground','receptie'));
exception when duplicate_object then null; end $$;
