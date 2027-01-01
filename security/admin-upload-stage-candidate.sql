-- REVIEW ONLY: isolated upload staging; no file processing or root publication.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.upload_stages (
 operation_id uuid PRIMARY KEY, actor_auth_id uuid NOT NULL, actor_session_id uuid NOT NULL,
 actor_id text NOT NULL, file_name text NOT NULL, expected_bytes bigint NOT NULL CHECK(expected_bytes BETWEEN 1 AND 52428800),
 storage_path text NOT NULL UNIQUE, reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL, staged_at timestamptz
);
ALTER TABLE amimaper_private.upload_stages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.upload_stages FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX upload_stages_actor_time ON amimaper_private.upload_stages(actor_auth_id,reserved_at);
CREATE FUNCTION amimaper_private.upload_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (auth.jwt()->>'aal') IS NOT DISTINCT FROM 'aal2' AND amimaper_private.is_admin()
$$;
CREATE FUNCTION amimaper_private.upload_stage_allowed(p_name text,p_insert boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT amimaper_private.upload_admin() AND EXISTS(
 SELECT 1 FROM amimaper_private.upload_stages j WHERE j.storage_path=p_name
 AND j.actor_auth_id=auth.uid() AND j.actor_session_id::text=auth.jwt()->>'session_id'
 AND (NOT p_insert OR (j.staged_at IS NULL AND j.expires_at>statement_timestamp()))
 )
$$;
REVOKE ALL ON FUNCTION amimaper_private.upload_admin(),amimaper_private.upload_stage_allowed(text,boolean) FROM PUBLIC,anon,authenticated,service_role;
-- Storage policy evaluation must be able to execute this narrow boolean helper.
GRANT EXECUTE ON FUNCTION amimaper_private.upload_stage_allowed(text,boolean) TO authenticated;
CREATE FUNCTION public.amimaper_reserve_upload_stage(p_operation uuid,p_file text,p_bytes bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; dest text;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_file IS NULL OR octet_length(p_file)>240 OR p_file !~* '^[A-Za-z0-9_.가-힣-]+[.]xlsx$'
 OR lower(left(p_file,9))='geocache_' OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 52428800 THEN RAISE EXCEPTION 'Invalid upload' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('amimaper-upload:'||auth.uid()::text,0));
 IF (SELECT count(*) FROM amimaper_private.upload_stages WHERE actor_auth_id=auth.uid() AND reserved_at>clock_timestamp()-interval '1 minute')>=5 THEN RAISE EXCEPTION 'Upload rate exceeded' USING ERRCODE='55000'; END IF;
 dest:='incoming/secure/'||p_operation::text||'.xlsx';
 INSERT INTO amimaper_private.upload_stages(operation_id,actor_auth_id,actor_session_id,actor_id,file_name,expected_bytes,storage_path,expires_at)
 VALUES(p_operation,auth.uid(),(auth.jwt()->>'session_id')::uuid,a.id,p_file,p_bytes,dest,clock_timestamp()+interval '15 minutes');
 RETURN dest;
END $$;
CREATE FUNCTION public.amimaper_confirm_upload_stage(p_operation uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.upload_stages;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation AND actor_auth_id=auth.uid()
 AND actor_session_id::text=auth.jwt()->>'session_id' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Upload stage denied' USING ERRCODE='42501'; END IF;
 IF j.staged_at IS NOT NULL THEN RETURN 'staged'; END IF;
 IF j.expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=j.storage_path) THEN
 RAISE EXCEPTION 'Upload not confirmed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.upload_stages SET staged_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN 'staged';
END $$;
REVOKE ALL ON FUNCTION public.amimaper_reserve_upload_stage(uuid,text,bigint),public.amimaper_confirm_upload_stage(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Restrictive policies also close old permissive policies; no browser root/cache writes.
-- This candidate is only for the new Auth cutover, not the legacy production app.
CREATE POLICY amimaper_excel_stage_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(bucket_id<>'excels' OR amimaper_private.upload_stage_allowed(name,true));
CREATE POLICY amimaper_excel_stage_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(bucket_id<>'excels') WITH CHECK(bucket_id<>'excels');
CREATE POLICY amimaper_excel_stage_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(bucket_id<>'excels');
CREATE POLICY amimaper_excel_stage_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(bucket_id<>'excels' OR name NOT LIKE 'incoming/secure/%' OR amimaper_private.upload_stage_allowed(name,false));
-- No processing permission follows from a staged row. The future trusted worker
-- must validate actual byte count, workbook content, geocache and target version.
ROLLBACK;
