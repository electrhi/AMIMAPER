\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_claim_upload_validation(uuid,uuid),public.amimaper_finish_upload_validation(uuid,uuid,text,bigint,text,integer) TO service_role;
CREATE TEMP TABLE upload_validation_before AS SELECT
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(m)::text),'' ORDER BY id),'')) FROM public.meters m) AS meters,
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(e)::text),'' ORDER BY id),'')) FROM public.excel_files e) AS excel_files,
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(o)::text),'' ORDER BY bucket_id,name),'')) FROM storage.objects o WHERE name NOT LIKE 'incoming/secure/%') AS objects;
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_validation('30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Browser claim allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_validation('30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','validated',100,repeat('a',64),1); RAISE EXCEPTION 'Browser result allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE op uuid:='30000000-0000-0000-0000-000000000001'; claim uuid:='40000000-0000-0000-0000-000000000001'; j jsonb; BEGIN
 j:=public.amimaper_claim_upload_validation(op,claim);
 IF j->>'storage_path'<>'incoming/secure/'||op::text||'.xlsx' OR (j->>'expected_bytes')::bigint<>100 OR j->>'file_name'<>'가상.xlsx' THEN RAISE EXCEPTION 'Incorrect claim'; END IF;
 BEGIN PERFORM public.amimaper_claim_upload_validation(op,'40000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Duplicate claim allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_validation(op,claim,'validated',101,repeat('a',64),1); RAISE EXCEPTION 'Mismatched size allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_validation(op,'40000000-0000-0000-0000-000000000002','validated',100,repeat('a',64),1); RAISE EXCEPTION 'Foreign claim allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 IF NOT public.amimaper_finish_upload_validation(op,claim,'validated',100,repeat('a',64),1) THEN RAISE EXCEPTION 'Finish failed'; END IF;
 BEGIN PERFORM public.amimaper_finish_upload_validation(op,claim,'validated',100,repeat('a',64),1); RAISE EXCEPTION 'Replay allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
DO $$ DECLARE old record; BEGIN
 SELECT * INTO old FROM upload_validation_before;
 IF old.meters IS DISTINCT FROM (SELECT md5(coalesce(string_agg(md5(to_jsonb(m)::text),'' ORDER BY id),'')) FROM public.meters m)
 OR old.excel_files IS DISTINCT FROM (SELECT md5(coalesce(string_agg(md5(to_jsonb(e)::text),'' ORDER BY id),'')) FROM public.excel_files e)
 OR old.objects IS DISTINCT FROM (SELECT md5(coalesce(string_agg(md5(to_jsonb(o)::text),'' ORDER BY bucket_id,name),'')) FROM storage.objects o WHERE name NOT LIKE 'incoming/secure/%') THEN RAISE EXCEPTION 'Existing data changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.upload_stages WHERE operation_id='30000000-0000-0000-0000-000000000001' AND validation_status='validated' AND actual_bytes=100 AND inventory_count=1) THEN RAISE EXCEPTION 'Validation audit missing'; END IF;
END $$;
\echo PASS service-only upload validation, one-time claim, result checks and unchanged existing data
