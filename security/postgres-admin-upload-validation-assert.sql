\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_claim_upload_validation(uuid,uuid),public.amimaper_finish_upload_validation(uuid,uuid,text,bigint,text,integer) TO service_role;
INSERT INTO public.excel_files(id) VALUES('50000000-0000-0000-0000-000000000001');
CREATE TEMP TABLE upload_validation_before AS
 SELECT 'meters'::text AS source,to_jsonb(m) AS row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o WHERE name NOT LIKE 'incoming/secure/%'
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;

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
CREATE TEMP TABLE upload_validation_after AS
 SELECT 'meters'::text AS source,to_jsonb(m) AS row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o WHERE name NOT LIKE 'incoming/secure/%'
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
DO $$ BEGIN
 IF EXISTS(SELECT * FROM upload_validation_before EXCEPT ALL SELECT * FROM upload_validation_after)
 OR EXISTS(SELECT * FROM upload_validation_after EXCEPT ALL SELECT * FROM upload_validation_before)
 THEN RAISE EXCEPTION 'Existing data changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.upload_stages WHERE operation_id='30000000-0000-0000-0000-000000000001' AND validation_status='validated' AND actual_bytes=100 AND inventory_count=1) THEN RAISE EXCEPTION 'Validation audit missing'; END IF;
END $$;
\echo PASS service-only upload validation, one-time claim, result checks and unchanged existing data
