-- iXperium catalogue, inventory and lending data. Apply as one reviewed migration.
create extension if not exists btree_gist with schema extensions;
set search_path = public, extensions;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('catalog-images','catalog-images',true,10485760,array['image/jpeg','image/png','image/webp'])
on conflict(id) do nothing;

create table if not exists public.catalog_products (
  id text primary key check (id ~ '^ix-[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null, category_id text not null, category_name text not null,
  featured boolean not null default false, one_liner text not null default '',
  description text not null, education text not null default '',
  image_url text not null default '', youtube_url text not null default '',
  catalog_status text not null default 'onbekend'
    check (catalog_status in ('beschikbaar','op-aanvraag','informeer-bij-balie','onbekend')),
  sort_order integer not null default 999,
  tablet_mode text not null default 'none' check (tablet_mode in ('none','required','optional')),
  inventory_checked boolean not null default false,
  catalog_visible boolean not null default false,
  content_approved boolean not null default false,
  reservation_email text not null default '', reservation_subject text not null default '',
  reservation_body text not null default '', updated_at timestamptz not null default now()
);

create table if not exists public.inventory_units (
  id uuid primary key default gen_random_uuid(),
  code text not null unique, product_id text not null references public.catalog_products(id),
  asset_number text not null default '',
  source_status text not null check (source_status in ('concept','inzetbaar','buiten_gebruik','afgevoerd')),
  checked_on date, note text not null default '',
  temporarily_blocked boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists inventory_units_product_status_idx
  on public.inventory_units(product_id,source_status) where not temporarily_blocked;

create table if not exists public.tablet_suitability (
  unit_id uuid not null references public.inventory_units(id),
  product_id text not null references public.catalog_products(id),
  app_ok boolean not null, license_ok boolean not null,
  expires_on date, checked_on date,
  primary key(unit_id,product_id)
);

create table if not exists public.loan_requests (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  borrower_name text not null, borrower_email text not null,
  pickup_at timestamptz not null, return_at timestamptz not null,
  status text not null check (status in
    ('unverified','pending','proposed','confirmed','issued','returned','rejected','cancelled','unavailable')),
  verify_hash text not null unique, verify_expires_at timestamptz not null,
  personal_hash text unique, proposed_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (return_at > pickup_at)
);
create index if not exists loan_requests_status_pickup_idx
  on public.loan_requests(status,pickup_at);
create index if not exists loan_requests_borrower_idx
  on public.loan_requests(borrower_email,created_at desc);

create table if not exists public.loan_request_items (
  request_id uuid not null references public.loan_requests(id),
  product_id text not null references public.catalog_products(id),
  quantity integer not null check (quantity between 1 and 20),
  optional_tablet boolean not null default false,
  primary key(request_id,product_id)
);

create table if not exists public.unit_allocations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.loan_requests(id),
  unit_id uuid not null references public.inventory_units(id),
  start_at timestamptz not null, end_at timestamptz not null,
  active boolean not null default true,
  check (end_at > start_at),
  constraint no_double_booking exclude using gist
    (unit_id with =, tstzrange(start_at,end_at,'[)') with &&) where (active)
);
create index if not exists unit_allocations_request_idx on public.unit_allocations(request_id) where active;

create table if not exists public.staff_allowed (
  email text primary key, can_manage_inventory boolean not null default false
);
create table if not exists public.staff_codes (
  email text primary key references public.staff_allowed(email),
  code_hash text not null, expires_at timestamptz not null
);
create table if not exists public.staff_sessions (
  token_hash text primary key, email text not null references public.staff_allowed(email),
  expires_at timestamptz not null
);
create table if not exists public.loan_outbox (
  id bigint generated always as identity primary key,
  recipient text not null, subject text not null, body text not null, link text not null default '',
  state text not null default 'pending' check (state in ('pending','sent','failed')),
  created_at timestamptz not null default now(), sent_at timestamptz
);
create index if not exists loan_outbox_pending_idx on public.loan_outbox(created_at) where state='pending';

create table if not exists public.catalog_sync_runs (
  id bigint generated always as identity primary key,
  source_hash text not null, source_modified_at timestamptz,
  state text not null check (state in ('success','error')),
  details jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.catalog_sync_state (
  singleton boolean primary key default true check (singleton),
  observed_hash text, observed_at timestamptz,
  published_hash text, published_at timestamptz
);
insert into public.catalog_sync_state(singleton) values(true) on conflict do nothing;

-- All access passes through authenticated Edge Functions. No table is exposed directly.
alter table public.catalog_products enable row level security;
alter table public.inventory_units enable row level security;
alter table public.tablet_suitability enable row level security;
alter table public.loan_requests enable row level security;
alter table public.loan_request_items enable row level security;
alter table public.unit_allocations enable row level security;
alter table public.staff_allowed enable row level security;
alter table public.staff_codes enable row level security;
alter table public.staff_sessions enable row level security;
alter table public.loan_outbox enable row level security;
alter table public.catalog_sync_runs enable row level security;
alter table public.catalog_sync_state enable row level security;
revoke all on all tables in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function public.publish_catalog_snapshot(snapshot jsonb, p_source_hash text, p_source_modified_at timestamptz)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  item jsonb;
  old_id text;
  uid uuid;
  product_count integer := 0;
  unit_count integer := 0;
  suitability_count integer := 0;
begin
  perform pg_advisory_xact_lock(1984310);
  if jsonb_typeof(snapshot->'products') <> 'array'
     or jsonb_typeof(snapshot->'units') <> 'array'
     or jsonb_typeof(snapshot->'compatibility') <> 'array' then
    raise exception 'Ongeldige catalogussnapshot';
  end if;
  if exists (select 1 from public.catalog_products p
    where not exists (select 1 from jsonb_array_elements(snapshot->'products') x where x->>'id'=p.id)) then
    raise exception 'Een bestaande product-ID ontbreekt in Excel';
  end if;
  -- Exemplaren die uit de spreadsheet zijn gehaald en nooit zijn uitgeleend, verdwijnen ook hier.
  delete from public.tablet_suitability t using public.inventory_units u
    where t.unit_id=u.id
      and not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
      and not exists (select 1 from public.unit_allocations a where a.unit_id=u.id);
  delete from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code)
      and not exists (select 1 from public.unit_allocations a where a.unit_id=u.id);
  select string_agg(u.code, ', ' order by u.code) into old_id from public.inventory_units u
    where not exists (select 1 from jsonb_array_elements(snapshot->'units') x where x->>'code'=u.code);
  if old_id is not null then
    raise exception 'Exemplaren ontbreken in de spreadsheet maar zijn al eens uitgeleend: %. Zet ze terug met status afgevoerd.', old_id;
  end if;
  old_id := null;
  for item in select * from jsonb_array_elements(snapshot->'products') loop
    insert into public.catalog_products(id,name,category_id,category_name,featured,one_liner,description,
      education,image_url,youtube_url,catalog_status,sort_order,tablet_mode,inventory_checked,
      catalog_visible,content_approved,reservation_email,reservation_subject,reservation_body)
    values(item->>'id',item->>'name',item->>'category_id',item->>'category_name',
      (item->>'featured')::boolean,item->>'one_liner',item->>'description',item->>'education',
      item->>'image_url',item->>'youtube_url',item->>'catalog_status',(item->>'sort_order')::integer,
      item->>'tablet_mode',(item->>'inventory_checked')::boolean,(item->>'catalog_visible')::boolean,
      (item->>'content_approved')::boolean,item->>'reservation_email',item->>'reservation_subject',item->>'reservation_body')
    on conflict(id) do update set name=excluded.name,category_id=excluded.category_id,
      category_name=excluded.category_name,featured=excluded.featured,one_liner=excluded.one_liner,
      description=excluded.description,education=excluded.education,image_url=excluded.image_url,
      youtube_url=excluded.youtube_url,catalog_status=excluded.catalog_status,sort_order=excluded.sort_order,
      tablet_mode=excluded.tablet_mode,inventory_checked=excluded.inventory_checked,
      catalog_visible=excluded.catalog_visible,content_approved=excluded.content_approved,
      reservation_email=excluded.reservation_email,reservation_subject=excluded.reservation_subject,
      reservation_body=excluded.reservation_body,updated_at=now();
    product_count := product_count + 1;
  end loop;
  for item in select * from jsonb_array_elements(snapshot->'units') loop
    select product_id into old_id from public.inventory_units where code=item->>'code';
    if old_id is not null and old_id <> item->>'product_id' then
      raise exception 'Exemplaar % mag niet naar ander product', item->>'code';
    end if;
    if item->>'source_status' <> 'inzetbaar' and exists (
      select 1 from public.unit_allocations a join public.inventory_units u on u.id=a.unit_id
      where u.code=item->>'code' and a.active) then
      raise exception 'Exemplaar % heeft een actieve boeking', item->>'code';
    end if;
    insert into public.inventory_units(code,product_id,asset_number,source_status,checked_on,note)
      values(item->>'code',item->>'product_id',item->>'asset_number',item->>'source_status',
             nullif(item->>'checked_on','')::date,item->>'note')
    on conflict(code) do update set asset_number=excluded.asset_number,
      source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note,updated_at=now();
    unit_count := unit_count + 1;
  end loop;
  delete from public.tablet_suitability;
  for item in select * from jsonb_array_elements(snapshot->'compatibility') loop
    select id into uid from public.inventory_units where code=item->>'code' and product_id='ix-ipad';
    if uid is null then raise exception 'Onbekende tablet %', item->>'code'; end if;
    insert into public.tablet_suitability(unit_id,product_id,app_ok,license_ok,expires_on,checked_on)
      values(uid,item->>'product_id',(item->>'app_ok')::boolean,(item->>'license_ok')::boolean,
             nullif(item->>'expires_on','')::date,nullif(item->>'checked_on','')::date);
    suitability_count := suitability_count + 1;
  end loop;
  update public.catalog_sync_state set published_hash=p_source_hash,published_at=now() where singleton;
  insert into public.catalog_sync_runs(source_hash,source_modified_at,state,details)
    values(p_source_hash,p_source_modified_at,'success',jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count));
  return jsonb_build_object('products',product_count,'units',unit_count,'tablet_links',suitability_count);
end;
$$;
revoke all on function public.publish_catalog_snapshot(jsonb,text,timestamptz) from public, anon, authenticated;
grant execute on function public.publish_catalog_snapshot(jsonb,text,timestamptz) to service_role;
