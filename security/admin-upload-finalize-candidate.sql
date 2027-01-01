-- REVIEW ONLY. Finalize a completed durable queue into private staged artifacts.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
ALTER TABLE amimaper_private.upload_batch_jobs ADD COLUMN final_claim uuid UNIQUE;
CREATE FUNCTION public.amimaper_claim_upload_finalization(p_operation uuid,p_claim uuid,p_final uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_batch_jobs; s amimaper_private.upload_stages; prefix text;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 SELECT * INTO j FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_final IS NULL OR j.final_claim IS NOT NULL OR j.active_batch IS NOT NULL OR j.processed<>j.total
 OR (SELECT count(*) FROM amimaper_private.upload_batch_addresses WHERE operation_id=p_operation AND attempted)<>j.total THEN RAISE EXCEPTION 'Queue incomplete or finalization pending review' USING ERRCODE='55000'; END IF;
 SELECT * INTO s FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 prefix:='incoming/secure/'||p_operation::text;
 IF s.storage_path IS DISTINCT FROM prefix||'.xlsx' OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=s.storage_path)
 OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name IN (prefix||'/prepared.xlsx',prefix||'/geoCache.json')) THEN RAISE EXCEPTION 'Objects not ready' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.upload_batch_jobs SET final_claim=p_final WHERE operation_id=p_operation;
 RETURN jsonb_build_object('operation_id',p_operation,'final_id',p_final,'source_path',s.storage_path,'source_bytes',s.actual_bytes,'source_sha256',s.workbook_sha256,'inventory_count',s.inventory_count,'total',j.total,'workbook_path',prefix||'/prepared.xlsx','cache_path',prefix||'/geoCache.json');
END $$;
CREATE FUNCTION public.amimaper_read_upload_batch_results(p_operation uuid,p_claim uuid,p_final uuid,p_after integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_batch_jobs; result jsonb;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 SELECT * INTO j FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_final IS NULL OR j.final_claim IS DISTINCT FROM p_final OR j.active_batch IS NOT NULL OR j.processed<>j.total OR p_after IS NULL OR p_after NOT BETWEEN 0 AND j.total THEN RAISE EXCEPTION 'Finalization denied' USING ERRCODE='55000'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('ordinal',ordinal,'address',address,'entry',entry) ORDER BY ordinal),'[]'::jsonb) INTO result
 FROM (SELECT ordinal,address,entry FROM amimaper_private.upload_batch_addresses WHERE operation_id=p_operation AND attempted AND ordinal>p_after ORDER BY ordinal LIMIT 100) x;
 RETURN result;
END $$;
-- Preserve the original small-job prototype; prevent it from bypassing the durable claim.
ALTER FUNCTION public.amimaper_finish_upload_preparation(uuid,uuid,text,text,text,bigint,bigint) RENAME TO amimaper_finish_upload_preparation_internal;
REVOKE ALL ON FUNCTION public.amimaper_finish_upload_preparation_internal(uuid,uuid,text,text,text,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.amimaper_finish_upload_preparation(p_operation uuid,p_claim uuid,p_status text,p_workbook_sha text,p_cache_sha text,p_workbook_bytes bigint,p_cache_bytes bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 IF EXISTS(SELECT 1 FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation) THEN RAISE EXCEPTION 'Durable finalization required' USING ERRCODE='55000'; END IF;
 RETURN public.amimaper_finish_upload_preparation_internal(p_operation,p_claim,p_status,p_workbook_sha,p_cache_sha,p_workbook_bytes,p_cache_bytes);
END $$;
CREATE FUNCTION public.amimaper_finish_upload_finalization(p_operation uuid,p_claim uuid,p_final uuid,p_status text,p_workbook_sha text,p_cache_sha text,p_workbook_bytes bigint,p_cache_bytes bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_batch_jobs;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 SELECT * INTO j FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_final IS NULL OR j.final_claim IS DISTINCT FROM p_final OR j.active_batch IS NOT NULL OR j.processed<>j.total THEN RAISE EXCEPTION 'Finalization denied' USING ERRCODE='55000'; END IF;
 RETURN public.amimaper_finish_upload_preparation_internal(p_operation,p_claim,p_status,p_workbook_sha,p_cache_sha,p_workbook_bytes,p_cache_bytes);
END $$;
REVOKE ALL ON FUNCTION public.amimaper_claim_upload_finalization(uuid,uuid,uuid),public.amimaper_read_upload_batch_results(uuid,uuid,uuid,integer),public.amimaper_finish_upload_finalization(uuid,uuid,uuid,text,text,text,bigint,bigint),public.amimaper_finish_upload_preparation(uuid,uuid,text,text,text,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
-- No grants except isolated CI. No root publication, account assignment or existing data update.
ROLLBACK;
