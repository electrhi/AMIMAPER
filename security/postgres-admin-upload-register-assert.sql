\set ON_ERROR_STOP on
-- Add only fixture metadata columns, matching the production schema read-only inspection.
ALTER TABLE public.excel_files ADD COLUMN file_name text,ADD COLUMN original_name text,ADD COLUMN storage_path text,ADD COLUMN status text,ADD COLUMN uploaded_by text,ADD COLUMN progress_pct integer,ADD COLUMN progress_message text;
GRANT EXECUTE ON FUNCTION public.amimaper_claim_upload_registration(uuid,uuid),public.amimaper_upload_registration_generation(uuid,uuid),public.amimaper_finish_upload_registration(uuid,uuid,bigint,jsonb),public.amimaper_fail_upload_registration(uuid,uuid) TO service_role;
-- Existing filename collision must not reserve or overwrite.
UPDATE amimaper_private.upload_stages SET file_name='a.xlsx' WHERE operation_id='70000000-0000-0000-0000-000000000001';
SET ROLE service_role;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_registration('70000000-0000-0000-0000-000000000001',gen_random_uuid()); RAISE EXCEPTION 'Existing file allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
UPDATE amimaper_private.upload_stages SET file_name='batch-fixture.xlsx' WHERE operation_id='70000000-0000-0000-0000-000000000001';
CREATE TEMP TABLE registration_before AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_registration('70000000-0000-0000-0000-000000000001',gen_random_uuid()); RAISE EXCEPTION 'Browser reservation allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
SELECT public.amimaper_claim_upload_registration('70000000-0000-0000-0000-000000000001','74000000-0000-0000-0000-000000000001');
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_registration('70000000-0000-0000-0000-000000000001',gen_random_uuid()); RAISE EXCEPTION 'Duplicate reservation allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO storage.objects VALUES('excels','batch-fixture.xlsx'),('excels','geoCache_batch-fixture.xlsx.json');
-- Simulate a competing webhook that already populated inventory, while still pending.
SET ROLE service_role;
SELECT public.amimaper_publish_generation('batch-fixture.xlsx',public.amimaper_upload_registration_generation('70000000-0000-0000-0000-000000000001','74000000-0000-0000-0000-000000000001'),'[{"meter_id":"new","address":"가상","no_coord":false,"lat":36,"lng":127}]');
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name IN('batch-fixture.xlsx','geoCache_batch-fixture.xlsx.json')) THEN RAISE EXCEPTION 'Pending pair visible'; END IF;
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','','batch-fixture.xlsx'); RAISE EXCEPTION 'Pending assignment allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx') THEN RAISE EXCEPTION 'Existing file hidden'; END IF;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE op uuid:='70000000-0000-0000-0000-000000000001'; claim uuid:='74000000-0000-0000-0000-000000000001'; g bigint; rows jsonb; BEGIN
 g:=public.amimaper_upload_registration_generation(op,claim);
 SELECT jsonb_agg(jsonb_build_object('meter_id','new'||i,'address','가상 '||i,'no_coord',false,'lat',36,'lng',127)) INTO rows FROM generate_series(1,371)i;
 BEGIN PERFORM public.amimaper_finish_upload_registration(op,claim,g-1,rows); RAISE EXCEPTION 'Stale generation accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.amimaper_finish_upload_registration(op,claim,g,rows)<>'batch-fixture.xlsx' THEN RAISE EXCEPTION 'Registration failed'; END IF;
 BEGIN PERFORM public.amimaper_finish_upload_registration(op,claim,g,rows); RAISE EXCEPTION 'Replay accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.excel_files WHERE file_name='batch-fixture.xlsx' AND status='ready') OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name IN('batch-fixture.xlsx','geoCache_batch-fixture.xlsx.json'))<>2 THEN RAISE EXCEPTION 'Registered pair hidden'; END IF;
END $$;
RESET ROLE;
CREATE TEMP TABLE registration_after AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e WHERE file_name IS DISTINCT FROM 'batch-fixture.xlsx'
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o WHERE NOT(bucket_id='excels' AND name IN ('batch-fixture.xlsx','geoCache_batch-fixture.xlsx.json'))
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
DO $$ BEGIN
 IF EXISTS(SELECT * FROM registration_before EXCEPT ALL SELECT * FROM registration_after) OR EXISTS(SELECT * FROM registration_after EXCEPT ALL SELECT * FROM registration_before) THEN RAISE EXCEPTION 'Existing rows changed'; END IF;
 IF (SELECT count(*) FROM amimaper_private.meter_inventory WHERE data_file='batch-fixture.xlsx')<>371 THEN RAISE EXCEPTION 'Inventory mismatch'; END IF;
END $$;
-- The original assignment RPC can now assign explicitly; no auto-assignment.
SET ROLE authenticated;
SELECT public.amimaper_admin_assign_file('modem','','batch-fixture.xlsx');
RESET ROLE;
DO $$ BEGIN IF (SELECT data_file FROM public.users WHERE id='modem') IS DISTINCT FROM 'batch-fixture.xlsx' THEN RAISE EXCEPTION 'Assignment failed'; END IF; END $$;
\echo PASS new-file registration, hidden incomplete pair, generation check, existing data preservation and explicit assignment
