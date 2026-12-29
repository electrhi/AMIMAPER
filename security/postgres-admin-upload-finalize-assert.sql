\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_claim_upload_finalization(uuid,uuid,uuid),public.amimaper_read_upload_batch_results(uuid,uuid,uuid,integer),public.amimaper_finish_upload_finalization(uuid,uuid,uuid,text,text,text,bigint,bigint),public.amimaper_finish_upload_preparation(uuid,uuid,text,text,text,bigint,bigint) TO service_role;
INSERT INTO storage.objects VALUES('excels','incoming/secure/70000000-0000-0000-0000-000000000001.xlsx');
CREATE TEMP TABLE final_before AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_read_upload_batch_results('70000000-0000-0000-0000-000000000001','71000000-0000-0000-0000-000000000001','73000000-0000-0000-0000-000000000001',0); RAISE EXCEPTION 'Browser read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE op uuid:='70000000-0000-0000-0000-000000000001'; claim uuid:='71000000-0000-0000-0000-000000000001'; fin uuid:='73000000-0000-0000-0000-000000000001'; j jsonb; page jsonb; BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_finalization('70000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002',gen_random_uuid()); RAISE EXCEPTION 'Incomplete queue allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_preparation(op,claim,'needs_review',NULL,NULL,NULL,NULL); RAISE EXCEPTION 'Old completion bypass'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_preparation_internal(op,claim,'needs_review',NULL,NULL,NULL,NULL); RAISE EXCEPTION 'Internal RPC exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 j:=public.amimaper_claim_upload_finalization(op,claim,fin);
 IF (j->>'total')::integer<>371 THEN RAISE EXCEPTION 'Wrong total'; END IF;
 BEGIN PERFORM public.amimaper_claim_upload_finalization(op,claim,gen_random_uuid()); RAISE EXCEPTION 'Duplicate finalization'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 page:=public.amimaper_read_upload_batch_results(op,claim,fin,0);
 IF jsonb_array_length(page)<>100 OR page->0->>'ordinal'<>'1' THEN RAISE EXCEPTION 'First page incorrect'; END IF;
 page:=public.amimaper_read_upload_batch_results(op,claim,fin,300);
 IF jsonb_array_length(page)<>71 OR page->70->>'ordinal'<>'371' THEN RAISE EXCEPTION 'Last page incorrect'; END IF;
 BEGIN PERFORM public.amimaper_read_upload_batch_results(op,claim,gen_random_uuid(),0); RAISE EXCEPTION 'Wrong token read'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_finalization(op,claim,fin,'prepared',repeat('b',64),repeat('c',64),100,50); RAISE EXCEPTION 'Missing outputs accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO storage.objects VALUES('excels','incoming/secure/70000000-0000-0000-0000-000000000001/prepared.xlsx'),('excels','incoming/secure/70000000-0000-0000-0000-000000000001/geoCache.json');
SET ROLE service_role;
SELECT public.amimaper_finish_upload_finalization('70000000-0000-0000-0000-000000000001','71000000-0000-0000-0000-000000000001','73000000-0000-0000-0000-000000000001','prepared',repeat('b',64),repeat('c',64),100,50);
RESET ROLE;
CREATE TEMP TABLE final_after AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o WHERE NOT(bucket_id='excels' AND name IN ('incoming/secure/70000000-0000-0000-0000-000000000001/prepared.xlsx','incoming/secure/70000000-0000-0000-0000-000000000001/geoCache.json'))
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
DO $$ BEGIN
 IF EXISTS(SELECT * FROM final_before EXCEPT ALL SELECT * FROM final_after) OR EXISTS(SELECT * FROM final_after EXCEPT ALL SELECT * FROM final_before) THEN RAISE EXCEPTION 'Existing data changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.upload_stages WHERE operation_id='70000000-0000-0000-0000-000000000001' AND preparation_status='prepared') THEN RAISE EXCEPTION 'Prepared state missing'; END IF;
END $$;
\echo PASS durable finalization complete-queue gate, paged results, private pair and unchanged existing rows
