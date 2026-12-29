-- REVIEW ONLY. Server-only step selection after the registration candidate.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
-- Return the next eligible operation, not caller-supplied paths or stage names.
-- Existing one-time claims and batch transactions remain the mutation authority.
CREATE FUNCTION public.amimaper_upload_next_step(p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s amimaper_private.upload_stages; b amimaper_private.upload_batch_jobs; r amimaper_private.upload_registrations;
BEGIN
 SELECT * INTO s FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown upload' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(s.actor_auth_id,s.actor_session_id);
 SELECT * INTO s FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 SELECT * INTO r FROM amimaper_private.upload_registrations WHERE operation_id=p_operation;
 IF FOUND THEN
  RETURN jsonb_build_object('step',CASE WHEN r.status='registered' THEN 'registered' ELSE 'needs_review' END);
 END IF;
 IF s.staged_at IS NULL THEN RETURN jsonb_build_object('step','awaiting_upload'); END IF;
 IF s.validation_status='rejected' THEN RETURN jsonb_build_object('step','rejected'); END IF;
 IF s.validation_status IS NULL AND s.validation_claim IS NULL AND s.expires_at>clock_timestamp() THEN
  RETURN jsonb_build_object('step','validate');
 END IF;
 IF s.validation_status IS DISTINCT FROM 'validated' THEN RETURN jsonb_build_object('step','needs_review'); END IF;
 IF s.preparation_status='prepared' THEN RETURN jsonb_build_object('step','register'); END IF;
 IF s.preparation_status IS NULL AND s.preparation_claim IS NULL THEN RETURN jsonb_build_object('step','initialize'); END IF;
 IF s.preparation_status IS DISTINCT FROM 'preparing' OR s.preparation_claim IS NULL THEN RETURN jsonb_build_object('step','needs_review'); END IF;
 SELECT * INTO b FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation;
 IF NOT FOUND OR b.active_batch IS NOT NULL OR b.final_claim IS NOT NULL THEN RETURN jsonb_build_object('step','needs_review'); END IF;
 RETURN jsonb_build_object('step',CASE WHEN b.processed=b.total THEN 'finalize' ELSE 'batch' END,'claim_id',s.preparation_claim);
END $$;
REVOKE ALL ON FUNCTION public.amimaper_upload_next_step(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- No browser endpoint, job schedule or production grants. The trusted caller
-- must enforce one outstanding invocation per operation and review ambiguous
-- outcomes before dispatching another step. This selector does not claim work.
ROLLBACK;
