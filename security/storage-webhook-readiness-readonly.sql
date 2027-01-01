-- Read-only production readiness report. No object names, data rows or secrets.
BEGIN READ ONLY;
SET LOCAL statement_timeout='5000ms';
SELECT jsonb_build_object(
 'extensions',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',extname,'version',extversion)),'[]'::jsonb) FROM pg_extension WHERE extname IN ('pg_net','pg_cron','supabase_vault','pgsodium')),
 'bucket',(SELECT jsonb_build_object('exists',true,'public',public,'file_size_limit',file_size_limit) FROM storage.buckets WHERE id='excels'),
 'objects',(SELECT jsonb_build_object(
  'xlsx',count(*) FILTER(WHERE name ~* '^[^/]+[.]xlsx$'),
  'xls',count(*) FILTER(WHERE name ~* '^[^/]+[.]xls$'),
  'cache',count(*) FILTER(WHERE name ~* '^geoCache_[^/]+[.]xlsx?[.]json$'),
  'root_xlsx_over_50mib',count(*) FILTER(WHERE name ~* '^[^/]+[.]xlsx$' AND CASE WHEN metadata->>'size' ~ '^[0-9]{1,16}$' THEN (metadata->>'size')::bigint>52428800 ELSE false END),
  'largest_xlsx_bytes',max(CASE WHEN name ~* '^[^/]+[.]xlsx$' AND metadata->>'size' ~ '^[0-9]{1,16}$' THEN (metadata->>'size')::bigint END),
  'largest_cache_bytes',max(CASE WHEN name ~* '^geoCache_[^/]+[.]xlsx?[.]json$' AND metadata->>'size' ~ '^[0-9]{1,16}$' THEN (metadata->>'size')::bigint END))
 FROM storage.objects WHERE bucket_id='excels'),
 'candidate_objects',jsonb_build_object('inventory',to_regclass('amimaper_private.meter_inventory') IS NOT NULL,'outbox',to_regclass('amimaper_private.storage_webhook_outbox') IS NOT NULL,'existence_rpc',to_regprocedure('public.amimaper_webhook_object_exists(text)') IS NOT NULL,'legacy_rpc',to_regprocedure('public.upsert_meters_admin(jsonb)') IS NOT NULL),
 'plaintext_acl',(SELECT jsonb_agg(jsonb_build_object('role',rolname,'queue_select',CASE WHEN to_regclass('net.http_request_queue') IS NOT NULL THEN has_any_column_privilege(oid,to_regclass('net.http_request_queue'),'SELECT') ELSE NULL END,'vault_select',CASE WHEN to_regclass('vault.decrypted_secrets') IS NOT NULL THEN has_any_column_privilege(oid,to_regclass('vault.decrypted_secrets'),'SELECT') ELSE NULL END) ORDER BY rolname) FROM pg_roles WHERE rolname IN ('anon','authenticated','authenticator','service_role'))
) AS readiness;
COMMIT;
