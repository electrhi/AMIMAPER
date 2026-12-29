\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_claim_upload_preparation(uuid,uuid),public.amimaper_finish_upload_preparation(uuid,uuid,text,text,text,bigint,bigint) TO service_role;
CREATE TEMP TABLE upload_output_before AS
 SELECT 'meters'::text AS source,to_jsonb(m) AS row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_preparation('30000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Browser claim allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO storage.objects VALUES('excels','incoming/secure/30000000-0000-0000-0000-000000000001/prepared.xlsx'); RAISE EXCEPTION 'Browser output allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE op uuid:='30000000-0000-0000-0000-000000000001'; claim uuid:='60000000-0000-0000-0000-000000000001'; j jsonb; BEGIN
 j:=public.amimaper_claim_upload_preparation(op,claim);
 IF j->>'source_sha256'<>repeat('a',64) OR (j->>'source_bytes')::bigint<>100 OR j->>'workbook_path'<>'incoming/secure/'||op::text||'/prepared.xlsx' THEN RAISE EXCEPTION 'Wrong claim'; END IF;
 BEGIN PERFORM public.amimaper_claim_upload_preparation(op,'60000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Duplicate claim'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_preparation(op,claim,'prepared',repeat('b',64),repeat('c',64),100,50); RAISE EXCEPTION 'Missing pair accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO storage.objects VALUES('excels','incoming/secure/30000000-0000-0000-0000-000000000001/prepared.xlsx');
SET ROLE service_role;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_finish_upload_preparation('30000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001','prepared',repeat('b',64),repeat('c',64),100,50); RAISE EXCEPTION 'Partial pair accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO storage.objects VALUES('excels','incoming/secure/30000000-0000-0000-0000-000000000001/geoCache.json');
SET ROLE service_role;
DO $$ DECLARE op uuid:='30000000-0000-0000-0000-000000000001'; claim uuid:='60000000-0000-0000-0000-000000000001'; BEGIN
 BEGIN PERFORM public.amimaper_finish_upload_preparation(op,'60000000-0000-0000-0000-000000000002','prepared',repeat('b',64),repeat('c',64),100,50); RAISE EXCEPTION 'Wrong claim accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 IF NOT public.amimaper_finish_upload_preparation(op,claim,'prepared',repeat('b',64),repeat('c',64),100,50) THEN RAISE EXCEPTION 'Finish failed'; END IF;
 BEGIN PERFORM public.amimaper_finish_upload_preparation(op,claim,'prepared',repeat('b',64),repeat('c',64),100,50); RAISE EXCEPTION 'Replay accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name LIKE 'incoming/secure/30000000-0000-0000-0000-000000000001/%') THEN RAISE EXCEPTION 'Browser output read allowed'; END IF;
END $$;
RESET ROLE;
CREATE TEMP TABLE upload_output_after AS
 SELECT 'meters'::text AS source,to_jsonb(m) AS row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o WHERE NOT (bucket_id='excels' AND name IN ('incoming/secure/30000000-0000-0000-0000-000000000001/prepared.xlsx','incoming/secure/30000000-0000-0000-0000-000000000001/geoCache.json'))
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
DO $$ BEGIN
 IF EXISTS(SELECT * FROM upload_output_before EXCEPT ALL SELECT * FROM upload_output_after)
 OR EXISTS(SELECT * FROM upload_output_after EXCEPT ALL SELECT * FROM upload_output_before) THEN RAISE EXCEPTION 'Existing data changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.upload_stages WHERE operation_id='30000000-0000-0000-0000-000000000001' AND preparation_status='prepared' AND prepared_cache_sha256=repeat('c',64)) THEN RAISE EXCEPTION 'Prepared audit missing'; END IF;
END $$;
\echo PASS server-only prepared pair, partial output denial, no replay, preserved existing rows
