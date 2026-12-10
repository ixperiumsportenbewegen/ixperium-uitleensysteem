-- The job waits quietly until catalog_sync_secret has been saved in Vault and
-- the matching CATALOG_SYNC_SECRET plus Google Drive secrets are set on the function.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'ixperium-catalog-sync',
  '*/2 * * * *',
  $$
  select net.http_post(
    url := 'https://dtbpviuiallboyvxfwry.supabase.co/functions/v1/sync-catalog',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'catalog_sync_secret')
    ),
    body := '{}'::jsonb
  )
  where exists (select 1 from vault.decrypted_secrets where name = 'catalog_sync_secret');
  $$
);
