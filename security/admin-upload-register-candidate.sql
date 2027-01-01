-- REVIEW ONLY: new-name registration, no replacement of existing datasets.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.upload_registrations (
 operation_id uuid PRIMARY KEY REFERENCES amimaper_private.upload_stages(operation_id),
 claim_id uuid NOT NULL UNIQUE, file_name text NOT NULL UNIQUE, status text NOT NULL CHECK(status IN ('registering','registered','needs_review')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz
);
CREATE UNIQUE INDEX upload_registration_lower_name ON amimaper_private.upload_registrations(lower(file_name));
ALTER TABLE amimaper_private.upload_registrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.upload_registrations FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION amimaper_private.registered_upload_visible(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT 1 FROM amimaper_private.upload_registrations r
 WHERE r.status<>'registered' AND (r.file_name=p_name OR 'geoCache_'||r.file_name||'.json'=p_name))
$$;
REVOKE ALL ON FUNCTION amimaper_private.registered_upload_visible(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION amimaper_private.registered_upload_visible(text) TO authenticated;
CREATE POLICY amimaper_pending_registration_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(bucket_id<>'excels' OR amimaper_private.registered_upload_visible(name));
-- Hide unfinished root pairs from the existing list and deny assignment even if a
-- concurrent inventory webhook populates the new file before registration.
CREATE OR REPLACE FUNCTION public.amimaper_admin_assign_file(p_target text,p_expected text,p_file text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; target public.users; next_file text;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
  RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501';
 END IF;
 IF p_target IS NULL OR btrim(p_target)='' OR p_file IS NULL THEN RAISE EXCEPTION 'Invalid assignment'; END IF;
 SELECT u.* INTO target FROM public.users u WHERE u.id=p_target FOR UPDATE;
 IF NOT FOUND OR target.worker_type IS NULL OR target.worker_type NOT IN ('계기작업자','모뎀작업자','개통')
 OR (target.worker_type='개통' AND target.can_view_others IS TRUE) THEN
  RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501';
 END IF;
 IF target.data_file IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Assignment changed' USING ERRCODE='40001'; END IF;
 next_file:=btrim(p_file);
 IF upper(next_file)='EMPTY' THEN next_file:=''; END IF;
 IF next_file<>'' THEN
  IF next_file !~* '^[^/\\]+[.]xlsx?$' OR next_file LIKE 'geoCache_%' THEN RAISE EXCEPTION 'Invalid workbook'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(next_file,0));
  IF NOT amimaper_private.registered_upload_visible(next_file) THEN RAISE EXCEPTION 'Workbook registration pending' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=next_file)
     OR NOT EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file=next_file) THEN
   RAISE EXCEPTION 'Workbook not ready' USING ERRCODE='42501';
  END IF;
 END IF;
 IF target.data_file IS NOT DISTINCT FROM next_file THEN RETURN next_file; END IF;
 UPDATE public.users SET data_file=next_file WHERE id=p_target;
 INSERT INTO amimaper_private.assignment_audit(actor_id,actor_auth_id,target_id,old_file,new_file)
 VALUES(a.id,auth.uid(),target.id,target.data_file,next_file);
 RETURN next_file;
END $$;

CREATE FUNCTION public.amimaper_claim_upload_registration(p_operation uuid,p_claim uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages; prefix text; f text;
BEGIN
 IF p_operation IS NULL OR p_claim IS NULL THEN RAISE EXCEPTION 'Invalid claim' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 f:=j.file_name; prefix:='incoming/secure/'||p_operation::text;
 IF NOT FOUND OR j.preparation_status IS DISTINCT FROM 'prepared' OR f IS NULL OR octet_length(f)>240 OR f !~* '^[A-Za-z0-9_.가-힣-]+[.]xlsx$' OR lower(left(f,9))='geocache_'
 OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name IN (prefix||'/prepared.xlsx',prefix||'/geoCache.json'))<>2 THEN RAISE EXCEPTION 'Prepared pair unavailable' USING ERRCODE='55000'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('upload-register:'||lower(f),0));
 PERFORM pg_advisory_xact_lock(hashtextextended(f,0));
 IF EXISTS(SELECT 1 FROM amimaper_private.upload_registrations r WHERE r.operation_id=p_operation OR lower(r.file_name)=lower(f))
 OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND lower(name) IN(lower(f),lower('geoCache_'||f||'.json')))
 OR EXISTS(SELECT 1 FROM public.excel_files WHERE lower(file_name)=lower(f))
 OR EXISTS(SELECT 1 FROM public.users WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM public.meters WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM public.custom_markers WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM amimaper_private.inventory_generation WHERE lower(data_file)=lower(f))
 THEN RAISE EXCEPTION 'Existing dataset or registration; replacement forbidden' USING ERRCODE='55000'; END IF;
 INSERT INTO amimaper_private.upload_registrations(operation_id,claim_id,file_name,status) VALUES(p_operation,p_claim,f,'registering');
 RETURN jsonb_build_object('operation_id',p_operation,'claim_id',p_claim,'file_name',f,'workbook_path',prefix||'/prepared.xlsx','cache_path',prefix||'/geoCache.json','workbook_sha',j.prepared_workbook_sha256,'cache_sha',j.prepared_cache_sha256,'workbook_bytes',j.prepared_workbook_bytes,'cache_bytes',j.prepared_cache_bytes,'inventory_count',j.inventory_count);
END $$;
CREATE FUNCTION public.amimaper_upload_registration_generation(p_operation uuid,p_claim uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.upload_registrations; g bigint;
BEGIN
 SELECT * INTO r FROM amimaper_private.upload_registrations WHERE operation_id=p_operation AND claim_id=p_claim AND status='registering';
 IF NOT FOUND THEN RAISE EXCEPTION 'Registration denied' USING ERRCODE='55000'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(r.file_name,0));
 SELECT generation INTO g FROM amimaper_private.inventory_generation WHERE data_file=r.file_name;
 IF NOT FOUND OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name IN (r.file_name,'geoCache_'||r.file_name||'.json'))<>2 THEN RAISE EXCEPTION 'Root pair incomplete' USING ERRCODE='55000'; END IF;
 RETURN g;
END $$;
CREATE FUNCTION public.amimaper_finish_upload_registration(p_operation uuid,p_claim uuid,p_generation bigint,p_rows jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages; r amimaper_private.upload_registrations; f text;
BEGIN
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 SELECT * INTO r FROM amimaper_private.upload_registrations WHERE operation_id=p_operation AND claim_id=p_claim AND status='registering' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Registration denied' USING ERRCODE='55000'; END IF;
 f:=r.file_name;
 PERFORM pg_advisory_xact_lock(hashtextextended(f,0));
 IF j.preparation_status IS DISTINCT FROM 'prepared' OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) IS DISTINCT FROM j.inventory_count
 OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name IN (f,'geoCache_'||f||'.json'))<>2
 OR EXISTS(SELECT 1 FROM public.excel_files WHERE lower(file_name)=lower(f))
 OR EXISTS(SELECT 1 FROM public.users WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM public.meters WHERE lower(data_file)=lower(f))
 OR EXISTS(SELECT 1 FROM public.custom_markers WHERE lower(data_file)=lower(f))
 THEN RAISE EXCEPTION 'Registration conflict' USING ERRCODE='55000'; END IF;
 PERFORM public.amimaper_publish_generation(f,p_generation,p_rows);
 INSERT INTO public.excel_files(id,file_name,original_name,storage_path,status,uploaded_by,progress_pct,progress_message)
 VALUES(gen_random_uuid(),f,j.file_name,f,'ready',j.actor_id,100,'업로드 및 가공 완료');
 UPDATE amimaper_private.upload_registrations SET status='registered',finished_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN f;
END $$;
CREATE FUNCTION public.amimaper_fail_upload_registration(p_operation uuid,p_claim uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE amimaper_private.upload_registrations SET status='needs_review',finished_at=clock_timestamp()
 WHERE operation_id=p_operation AND claim_id=p_claim AND status='registering';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_claim_upload_registration(uuid,uuid),public.amimaper_upload_registration_generation(uuid,uuid),public.amimaper_finish_upload_registration(uuid,uuid,bigint,jsonb),public.amimaper_fail_upload_registration(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- No production grants. A live trusted server and Storage version guarantees are required.
ROLLBACK;
