-- REVIEW ONLY: NOT a migration. Never run on production as-is.
-- Requires completed Auth cutover, trusted admin lifecycle, reviewed location
-- views and service_role integration. Legacy browser login WILL stop working.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
  RAISE EXCEPTION 'Review-only candidate: explicit isolated test approval required';
 END IF;
 IF EXISTS (SELECT 1 FROM public.users u WHERE NOT EXISTS
 (SELECT 1 FROM amimaper_private.auth_links l WHERE l.legacy_user_id=u.id)) THEN
  RAISE EXCEPTION 'Unlinked legacy accounts remain';
 END IF;
END $$;
-- Remove all existing policies on these AMIMAPER-owned tables; export them
-- before cutover. Do not touch other public tables or other storage buckets.
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT schemaname,tablename,policyname FROM pg_policies
 WHERE schemaname='public' AND tablename IN ('users','meters','custom_markers','excel_files')
 LOOP EXECUTE format('DROP POLICY %I ON %I.%I',p.policyname,p.schemaname,p.tablename); END LOOP;
END $$;
CREATE FUNCTION amimaper_private.actor_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.id FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id
 WHERE l.auth_user_id=(SELECT auth.uid())
$$;
CREATE FUNCTION amimaper_private.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.users u WHERE u.id=amimaper_private.actor_id()
 AND u.worker_type='관리자')
$$;
CREATE FUNCTION amimaper_private.assigned_file() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT nullif(btrim(u.data_file),'') FROM public.users u
 WHERE u.id=amimaper_private.actor_id() AND lower(btrim(u.data_file)) NOT IN ('null','none','-')
$$;
REVOKE ALL ON FUNCTION amimaper_private.actor_id(),amimaper_private.is_admin(),amimaper_private.assigned_file() FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA amimaper_private TO authenticated;
GRANT EXECUTE ON FUNCTION amimaper_private.actor_id(),amimaper_private.is_admin(),amimaper_private.assigned_file() TO authenticated;
-- No browser password access or direct role/account mutation.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.users FROM PUBLIC,anon,authenticated;
GRANT SELECT(id,data_file,can_view_others,"Group",category,worker_type,info) ON public.users TO authenticated;
CREATE POLICY amimaper_users_read ON public.users FOR SELECT TO authenticated
 USING (id=(SELECT amimaper_private.actor_id()) OR (SELECT amimaper_private.is_admin()));
ALTER TABLE public.meters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_markers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.excel_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meters,public.custom_markers,public.excel_files FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.meters,public.custom_markers,public.excel_files TO authenticated;
-- Direct meter writes limited to existing status fields; INSERT/UPSERT must
-- move to a validated RPC with meter membership and role/status checks.
GRANT UPDATE(status,user_id,updated_at) ON public.meters TO authenticated;
CREATE POLICY amimaper_meters_read ON public.meters FOR SELECT TO authenticated
 USING (data_file=(SELECT amimaper_private.assigned_file()) OR (SELECT amimaper_private.is_admin()));
CREATE POLICY amimaper_meters_update ON public.meters FOR UPDATE TO authenticated
 USING (data_file=(SELECT amimaper_private.assigned_file()))
 WITH CHECK (data_file=(SELECT amimaper_private.assigned_file()) AND user_id=(SELECT amimaper_private.actor_id()));
GRANT INSERT,UPDATE,DELETE ON public.custom_markers TO authenticated;
CREATE POLICY amimaper_markers_read ON public.custom_markers FOR SELECT TO authenticated
 USING (data_file=(SELECT amimaper_private.assigned_file()));
CREATE POLICY amimaper_markers_insert ON public.custom_markers FOR INSERT TO authenticated
 WITH CHECK (data_file=(SELECT amimaper_private.assigned_file()) AND created_by=(SELECT amimaper_private.actor_id()));
CREATE POLICY amimaper_markers_update ON public.custom_markers FOR UPDATE TO authenticated
 USING (data_file=(SELECT amimaper_private.assigned_file()))
 WITH CHECK (data_file=(SELECT amimaper_private.assigned_file()) AND created_by=(SELECT amimaper_private.actor_id()));
CREATE POLICY amimaper_markers_delete ON public.custom_markers FOR DELETE TO authenticated
 USING (data_file=(SELECT amimaper_private.assigned_file()));
CREATE POLICY amimaper_excel_metadata_read ON public.excel_files FOR SELECT TO authenticated
 USING ((SELECT amimaper_private.is_admin()));
-- Restrictive policies prevent old permissive storage policies from bypassing
-- the new checks, while leaving unrelated buckets unchanged.
CREATE POLICY amimaper_excel_anon_guard ON storage.objects AS RESTRICTIVE FOR ALL TO anon
 USING (bucket_id <> 'excels') WITH CHECK (bucket_id <> 'excels');
CREATE POLICY amimaper_excel_read_guard ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING (bucket_id <> 'excels' OR (SELECT amimaper_private.is_admin())
 OR name=(SELECT amimaper_private.assigned_file())
 OR name=('geoCache_'||(SELECT amimaper_private.assigned_file())||'.json'));
CREATE POLICY amimaper_excel_read ON storage.objects FOR SELECT TO authenticated
 USING (bucket_id='excels' AND ((SELECT amimaper_private.is_admin())
 OR name=(SELECT amimaper_private.assigned_file())
 OR name=('geoCache_'||(SELECT amimaper_private.assigned_file())||'.json')));
CREATE POLICY amimaper_excel_insert_guard ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (bucket_id <> 'excels' OR (SELECT amimaper_private.is_admin()));
CREATE POLICY amimaper_excel_update_guard ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (bucket_id <> 'excels' OR (SELECT amimaper_private.is_admin()))
 WITH CHECK (bucket_id <> 'excels' OR (SELECT amimaper_private.is_admin()));
CREATE POLICY amimaper_excel_delete_guard ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING (bucket_id <> 'excels' OR (SELECT amimaper_private.is_admin()));
CREATE POLICY amimaper_excel_admin_write ON storage.objects FOR ALL TO authenticated
 USING (bucket_id='excels' AND (SELECT amimaper_private.is_admin()))
 WITH CHECK (bucket_id='excels' AND (SELECT amimaper_private.is_admin()));
-- Bucket privacy must be changed through Storage API/dashboard in approved
-- cutover; SQL policies alone do not protect public download URLs.
-- Location views: fail closed until underlying tables and admin-only RPC
-- are reviewed. Do not blindly switch to invoker and expose other workers.
REVOKE ALL ON public.user_last_locations,public.user_last_locations_latest FROM PUBLIC,anon,authenticated;
-- Deliberately roll back even in isolated review. A deployable migration
-- requires separately approved compatibility changes and integration tests.
ROLLBACK;
