-- REVIEW ONLY: immutable prepared artifacts, not root publication.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
ALTER TABLE amimaper_private.upload_stages
 ADD COLUMN preparation_claim uuid UNIQUE,
 ADD COLUMN preparation_status text CHECK(preparation_status IN ('preparing','prepared','needs_review')),
 ADD COLUMN preparation_started_at timestamptz,
 ADD COLUMN preparation_finished_at timestamptz,
 ADD COLUMN prepared_workbook_sha256 text,
 ADD COLUMN prepared_cache_sha256 text,
 ADD COLUMN prepared_workbook_bytes bigint,
 ADD COLUMN prepared_cache_bytes bigint;
CREATE FUNCTION public.amimaper_claim_upload_preparation(p_operation uuid,p_claim uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages; prefix text;
BEGIN
 IF p_operation IS NULL OR p_claim IS NULL THEN RAISE EXCEPTION 'Invalid claim' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 prefix:='incoming/secure/'||p_operation::text||'/';
 IF NOT FOUND OR j.validation_status IS DISTINCT FROM 'validated' OR j.preparation_claim IS NOT NULL
 OR j.storage_path IS DISTINCT FROM 'incoming/secure/'||p_operation::text||'.xlsx'
 OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=j.storage_path)
 OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name IN (prefix||'prepared.xlsx',prefix||'geoCache.json'))
 THEN RAISE EXCEPTION 'Preparation not claimable' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.upload_stages SET preparation_claim=p_claim,preparation_status='preparing',preparation_started_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN jsonb_build_object('operation_id',p_operation,'claim_id',p_claim,'source_path',j.storage_path,'source_bytes',j.actual_bytes,'source_sha256',j.workbook_sha256,'inventory_count',j.inventory_count,'workbook_path',prefix||'prepared.xlsx','cache_path',prefix||'geoCache.json');
END $$;
CREATE FUNCTION public.amimaper_finish_upload_preparation(p_operation uuid,p_claim uuid,p_status text,p_workbook_sha text,p_cache_sha text,p_workbook_bytes bigint,p_cache_bytes bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages; prefix text;
BEGIN
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_claim IS NULL OR j.preparation_claim IS DISTINCT FROM p_claim OR j.preparation_status IS DISTINCT FROM 'preparing' THEN RAISE EXCEPTION 'Preparation claim denied' USING ERRCODE='55000'; END IF;
 prefix:='incoming/secure/'||p_operation::text||'/';
 IF p_status='prepared' THEN
  IF p_workbook_sha IS NULL OR p_cache_sha IS NULL OR p_workbook_sha !~ '^[0-9a-f]{64}$' OR p_cache_sha !~ '^[0-9a-f]{64}$'
  OR p_workbook_bytes IS NULL OR p_workbook_bytes NOT BETWEEN 1 AND 52428800 OR p_cache_bytes IS NULL OR p_cache_bytes NOT BETWEEN 1 AND 16777216
  OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=j.storage_path)
  OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name IN (prefix||'prepared.xlsx',prefix||'geoCache.json'))<>2
  THEN RAISE EXCEPTION 'Prepared pair unconfirmed' USING ERRCODE='22023'; END IF;
 ELSIF p_status IS DISTINCT FROM 'needs_review' OR p_workbook_sha IS NOT NULL OR p_cache_sha IS NOT NULL OR p_workbook_bytes IS NOT NULL OR p_cache_bytes IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid preparation result' USING ERRCODE='22023';
 END IF;
 UPDATE amimaper_private.upload_stages SET preparation_status=p_status,preparation_finished_at=clock_timestamp(),prepared_workbook_sha256=p_workbook_sha,prepared_cache_sha256=p_cache_sha,prepared_workbook_bytes=p_workbook_bytes,prepared_cache_bytes=p_cache_bytes WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_claim_upload_preparation(uuid,uuid),public.amimaper_finish_upload_preparation(uuid,uuid,text,text,text,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
-- The existing restrictive staging policies deny browser writes to these
-- output paths and deny their reads: neither path equals the reserved source.
-- No root object, excel_files, inventory, user assignment or meter update.
ROLLBACK;
