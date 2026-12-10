-- Syncfunctie controleert het cron-geheim tegen Vault, zodat het geheim nergens anders hoeft te staan.
create or replace function public.catalog_sync_secret_matches(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_secret) >= 32 and exists (
    select 1 from vault.decrypted_secrets where name = 'catalog_sync_secret' and decrypted_secret = p_secret), false);
$$;
revoke all on function public.catalog_sync_secret_matches(text) from public, anon, authenticated;
grant execute on function public.catalog_sync_secret_matches(text) to service_role;
