-- REVIEW ONLY. Install after admin-upload-stage-candidate.sql in disposable CI.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
ALTER TABLE amimaper_private.upload_stages
 ADD COLUMN validation_claim uuid UNIQUE,
 ADD COLUMN validation_started_at timestamptz,
 ADD COLUMN validation_finished_at timestamptz,
 ADD COLUMN validation_status text CHECK(validation_status IN ('validating','validated','rejected','needs_review')),
 ADD COLUMN actual_bytes bigint,
 ADD COLUMN workbook_sha256 text,
 ADD COLUMN inventory_count integer;
-- The trusted worker accepts an operation UUID, never a caller-supplied path.
CREATE FUNCTION public.amimaper_claim_upload_validation(p_operation uuid,p_claim uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages;
BEGIN
 IF p_claim IS NULL OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid claim' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR j.staged_at IS NULL OR j.validation_claim IS NOT NULL OR j.expires_at<=clock_timestamp()
 OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=j.storage_path) THEN
  RAISE EXCEPTION 'Stage not claimable' USING ERRCODE='55000';
 END IF;
 UPDATE amimaper_private.upload_stages SET validation_claim=p_claim,validation_started_at=clock_timestamp(),validation_status='validating' WHERE operation_id=p_operation;
 RETURN jsonb_build_object('operation_id',j.operation_id,'claim_id',p_claim,'storage_path',j.storage_path,'file_name',j.file_name,'expected_bytes',j.expected_bytes);
END $$;
CREATE FUNCTION public.amimaper_finish_upload_validation(p_operation uuid,p_claim uuid,p_status text,p_bytes bigint,p_digest text,p_count integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages;
BEGIN
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR j.validation_claim IS DISTINCT FROM p_claim OR p_claim IS NULL OR j.validation_status IS DISTINCT FROM 'validating' THEN RAISE EXCEPTION 'Validation claim denied' USING ERRCODE='55000'; END IF;
 IF p_status IS NULL OR p_status NOT IN ('validated','rejected','needs_review') THEN RAISE EXCEPTION 'Invalid result' USING ERRCODE='22023'; END IF;
 IF p_status='validated' THEN
  IF p_bytes IS DISTINCT FROM j.expected_bytes OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_count IS NULL OR p_count NOT BETWEEN 1 AND 100000
   OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=j.storage_path)
  THEN RAISE EXCEPTION 'Invalid validated result' USING ERRCODE='22023'; END IF;
 ELSIF p_bytes IS NOT NULL OR p_digest IS NOT NULL OR p_count IS NOT NULL THEN
  RAISE EXCEPTION 'Unexpected failed-result metadata' USING ERRCODE='22023';
 END IF;
 UPDATE amimaper_private.upload_stages SET validation_status=p_status,validation_finished_at=clock_timestamp(),actual_bytes=p_bytes,workbook_sha256=p_digest,inventory_count=p_count WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_claim_upload_validation(uuid,uuid),public.amimaper_finish_upload_validation(uuid,uuid,text,bigint,text,integer) FROM PUBLIC,anon,authenticated,service_role;
-- No root publication, job processing, coordinate generation or work record changes.
-- CI grants only the trusted service role. A later endpoint must authenticate its
-- operator before dispatch; these functions are not a browser API.
ROLLBACK;
