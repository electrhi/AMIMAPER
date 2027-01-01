\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_reserve_upload_stage(uuid,text,bigint),public.amimaper_confirm_upload_stage(uuid) TO authenticated;
-- The disposable Storage fixture has no uniqueness constraint; mirror the real bucket/name key.
CREATE UNIQUE INDEX fixture_storage_name_unique ON storage.objects(bucket_id,name);
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000005"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_reserve_upload_stage('30000000-0000-0000-0000-000000000001','fixture.xlsx',100); RAISE EXCEPTION 'Worker reserved stage'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal1","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_reserve_upload_stage('30000000-0000-0000-0000-000000000001','fixture.xlsx',100); RAISE EXCEPTION 'MFA bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ DECLARE op uuid:='30000000-0000-0000-0000-000000000001'; dest text; BEGIN
 BEGIN PERFORM public.amimaper_reserve_upload_stage(op,'../fixture.xlsx',100); RAISE EXCEPTION 'Traversal accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.amimaper_reserve_upload_stage(op,'geoCache_test.xlsx',100); RAISE EXCEPTION 'Reserved name accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.amimaper_reserve_upload_stage(op,'fixture.xlsx',52428801); RAISE EXCEPTION 'Oversized reservation'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN INSERT INTO storage.objects VALUES('excels','unreserved.xlsx'); RAISE EXCEPTION 'Root insert allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 dest:=public.amimaper_reserve_upload_stage(op,'가상.xlsx',100);
 IF dest<>'incoming/secure/'||op::text||'.xlsx' THEN RAISE EXCEPTION 'Wrong stage path'; END IF;
 BEGIN PERFORM public.amimaper_confirm_upload_stage(op); RAISE EXCEPTION 'Missing object confirmed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 INSERT INTO storage.objects VALUES('excels',dest);
 IF public.amimaper_confirm_upload_stage(op)<>'staged' THEN RAISE EXCEPTION 'Confirmation failed'; END IF;
 IF public.amimaper_confirm_upload_stage(op)<>'staged' THEN RAISE EXCEPTION 'Idempotent confirmation failed'; END IF;
 BEGIN INSERT INTO storage.objects VALUES('excels',dest); RAISE EXCEPTION 'Replay allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE storage.objects SET name='rewritten.xlsx' WHERE bucket_id='excels' AND name='a.xlsx';
 IF FOUND THEN RAISE EXCEPTION 'Root overwrite allowed'; END IF;
 DELETE FROM storage.objects WHERE bucket_id='excels' AND name=dest;
 IF FOUND THEN RAISE EXCEPTION 'Stage deletion allowed'; END IF;
 INSERT INTO storage.objects VALUES('other','upload-fixture.txt');
END $$;
RESET ROLE;
INSERT INTO auth.sessions(id,user_id,created_at) VALUES('10000000-0000-0000-0000-000000000015','00000000-0000-0000-0000-000000000004',clock_timestamp());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000015"}',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name LIKE 'incoming/secure/%') THEN RAISE EXCEPTION 'Other session can read stage'; END IF;
 BEGIN PERFORM public.amimaper_confirm_upload_stage('30000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Other session confirmed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM amimaper_private.upload_stages WHERE staged_at IS NOT NULL)<>1 OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx') THEN RAISE EXCEPTION 'Stage audit or root preservation failed'; END IF;
END $$;
\echo PASS administrator MFA upload staging, path isolation, no overwrite and session binding
