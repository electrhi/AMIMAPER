-- Read-only production preflight. Run as authorized DB operator.
-- Returns only counts, object names, grants and booleans. No credential
-- values, account IDs, workbook names, location data or secret contents.
BEGIN READ ONLY;
SET LOCAL statement_timeout='5000ms';
WITH roles AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','authenticator')
), app_tables AS (
 SELECT c.oid,c.relname,c.relrowsecurity
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname IN ('users','meters','custom_markers','excel_files')
), views AS (
 SELECT c.oid,c.relname,coalesce('security_invoker=true'=ANY(c.reloptions),false) AS invoker
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind='v' AND c.relname IN ('user_last_locations','user_last_locations_latest')
), rpc AS (
 SELECT p.oid,p.proname,pg_get_function_identity_arguments(p.oid) AS args,p.prosecdef
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN ('execute_sql','upsert_meters_admin')
), counts AS (
 SELECT (SELECT count(*) FROM public.users) AS legacy_accounts,
 (SELECT count(*) FROM auth.users) AS auth_accounts,
 (SELECT count(*) FROM amimaper_private.auth_links) AS links,
 (SELECT count(*) FROM public.users u WHERE NOT EXISTS(SELECT 1 FROM amimaper_private.auth_links l WHERE l.legacy_user_id=u.id)) AS unlinked_legacy,
 (SELECT count(*) FROM amimaper_private.auth_links l WHERE NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=l.legacy_user_id)) AS orphan_links,
 (SELECT count(*) FROM public.users WHERE worker_type='관리자') AS admins,
 (SELECT count(*) FROM public.users WHERE worker_type IN ('계기작업자','모뎀작업자','개통') AND NOT (worker_type='개통' AND can_view_others IS TRUE)) AS supported_workers
)
SELECT jsonb_build_object(
 'observed_at',clock_timestamp(),
 'counts',(SELECT to_jsonb(c) FROM counts c),
 'table_access',(SELECT jsonb_agg(jsonb_build_object('table',t.relname,'rls',t.relrowsecurity,'role',r.rolname,'select',has_table_privilege(r.oid,t.oid,'SELECT'),'insert',has_any_column_privilege(r.oid,t.oid,'INSERT'),'update',has_any_column_privilege(r.oid,t.oid,'UPDATE'),'delete',has_table_privilege(r.oid,t.oid,'DELETE'),'truncate',has_table_privilege(r.oid,t.oid,'TRUNCATE')) ORDER BY t.relname,r.rolname) FROM app_tables t CROSS JOIN roles r),
 'password_column',(SELECT jsonb_object_agg(rolname,has_column_privilege(oid,'public.users','password','SELECT')) FROM roles),
 'location_views',(SELECT jsonb_agg(jsonb_build_object('view',v.relname,'security_invoker',v.invoker,'anon_select',has_table_privilege('anon',v.oid,'SELECT'),'authenticated_select',has_table_privilege('authenticated',v.oid,'SELECT')) ORDER BY v.relname) FROM views v),
 'rpc_access',(SELECT jsonb_agg(jsonb_build_object('name',p.proname,'args',p.args,'security_definer',p.prosecdef,'role',r.rolname,'execute',has_function_privilege(r.oid,p.oid,'EXECUTE')) ORDER BY p.proname,p.args,r.rolname) FROM rpc p CROSS JOIN roles r),
 'storage',jsonb_build_object('excels_public',(SELECT public FROM storage.buckets WHERE id='excels'),'root_workbooks',(SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name !~ '/' AND name ~* '[.]xlsx?$'),'root_geocache',(SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name !~ '/' AND name ~ '^geoCache_.*[.]json$')),
 'extensions',(SELECT coalesce(jsonb_object_agg(extname,extversion),'{}'::jsonb) FROM pg_extension WHERE extname IN ('pg_net','pg_cron','supabase_vault')),
 'plaintext_surface_grants',(SELECT jsonb_agg(jsonb_build_object('role',r.rolname,'relation',v.name,'exists',v.rel IS NOT NULL,'can_read',CASE WHEN v.rel IS NULL THEN NULL ELSE has_table_privilege(r.oid,v.rel,'SELECT') OR has_any_column_privilege(r.oid,v.rel,'SELECT') END) ORDER BY v.name,r.rolname) FROM roles r CROSS JOIN (VALUES ('vault.decrypted_secrets',to_regclass('vault.decrypted_secrets')),('net.http_request_queue',to_regclass('net.http_request_queue'))) v(name,rel)),
 'candidate_objects',jsonb_build_object('first_login',to_regclass('amimaper_private.first_login_jobs') IS NOT NULL,'handoff_journal',to_regclass('amimaper_private.credential_handoff_journal') IS NOT NULL,'webhook_outbox',to_regclass('amimaper_private.storage_webhook_outbox') IS NOT NULL,'login_gate',to_regprocedure('public.amimaper_login_gate()') IS NOT NULL),
 'blocking_checks',jsonb_build_object(
 'all_four_app_tables_rls',(SELECT count(*)=4 AND coalesce(bool_and(relrowsecurity),false) FROM app_tables),
 'no_browser_password_select',NOT EXISTS(SELECT 1 FROM roles WHERE rolname IN ('anon','authenticated') AND has_column_privilege(oid,'public.users','password','SELECT')),
 'no_anon_app_table_access',NOT EXISTS(SELECT 1 FROM app_tables t WHERE has_any_column_privilege('anon',t.oid,'SELECT') OR has_any_column_privilege('anon',t.oid,'INSERT') OR has_any_column_privilege('anon',t.oid,'UPDATE') OR has_table_privilege('anon',t.oid,'DELETE') OR has_table_privilege('anon',t.oid,'TRUNCATE')),
 'no_browser_location_view_select',NOT EXISTS(SELECT 1 FROM views v WHERE has_table_privilege('anon',v.oid,'SELECT') OR has_table_privilege('authenticated',v.oid,'SELECT')),
 'private_excel_bucket',coalesce((SELECT NOT public FROM storage.buckets WHERE id='excels'),false),
 'all_legacy_linked',(SELECT unlinked_legacy=0 AND orphan_links=0 FROM counts),
 'supported_roles_only',(SELECT legacy_accounts=admins+supported_workers FROM counts),
 'pg_net_and_cron_present',(SELECT count(*)=2 FROM pg_extension WHERE extname IN ('pg_net','pg_cron')),
 'plaintext_surfaces_restricted',to_regclass('vault.decrypted_secrets') IS NOT NULL AND to_regclass('net.http_request_queue') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM roles r CROSS JOIN (VALUES(to_regclass('vault.decrypted_secrets')),(to_regclass('net.http_request_queue'))) v(rel) WHERE v.rel IS NOT NULL AND (has_table_privilege(r.oid,v.rel,'SELECT') OR has_any_column_privilege(r.oid,v.rel,'SELECT'))),
 'candidate_gate_installed',to_regprocedure('public.amimaper_login_gate()') IS NOT NULL AND to_regclass('amimaper_private.first_login_jobs') IS NOT NULL AND to_regclass('amimaper_private.credential_handoff_journal') IS NOT NULL
 )) AS production_preflight;
COMMIT;
