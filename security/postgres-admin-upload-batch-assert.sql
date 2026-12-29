\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_init_upload_batches(uuid,uuid,jsonb),public.amimaper_claim_upload_batch(uuid,uuid,uuid),public.amimaper_finish_upload_batch(uuid,uuid,uuid,integer,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.amimaper_upload_batch_progress(uuid) TO authenticated;
-- Synthetic independent operations; earlier prepared fixture remains intact.
INSERT INTO amimaper_private.upload_stages(operation_id,actor_auth_id,actor_session_id,actor_id,file_name,expected_bytes,storage_path,expires_at,staged_at,validation_status,actual_bytes,workbook_sha256,inventory_count,preparation_claim,preparation_status)
SELECT op,'00000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000014','admin','batch-fixture.xlsx',100,'incoming/secure/'||op||'.xlsx',clock_timestamp()+interval '15 minutes',clock_timestamp(),'validated',100,repeat('a',64),371,claim,'preparing'
FROM (VALUES ('70000000-0000-0000-0000-000000000001'::uuid,'71000000-0000-0000-0000-000000000001'::uuid),('70000000-0000-0000-0000-000000000002'::uuid,'71000000-0000-0000-0000-000000000002'::uuid)) v(op,claim);
CREATE TEMP TABLE batch_before AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
SET ROLE service_role;
DO $$ DECLARE op uuid:='70000000-0000-0000-0000-000000000001'; claim uuid:='71000000-0000-0000-0000-000000000001'; j jsonb; result jsonb; token uuid; cursor_value integer:=0; n integer:=0; BEGIN
 IF public.amimaper_init_upload_batches(op,claim,(SELECT jsonb_agg('가상 '||i ORDER BY i) FROM generate_series(1,371)i))<>371 THEN RAISE EXCEPTION 'Queue initialization failed'; END IF;
 LOOP
  token:=gen_random_uuid();
  j:=public.amimaper_claim_upload_batch(op,claim,token);
  IF (j->>'done')::boolean THEN EXIT; END IF;
  IF (j->>'processed')::int<>cursor_value OR jsonb_array_length(j->'addresses')<>least(35,371-cursor_value) THEN RAISE EXCEPTION 'Wrong cursor'; END IF;
  BEGIN PERFORM public.amimaper_claim_upload_batch(op,claim,gen_random_uuid()); RAISE EXCEPTION 'Concurrent batch accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  SELECT jsonb_agg(jsonb_build_object('address',v,'entry',CASE WHEN ord=1 THEN '{"lat":"36","lng":"127"}'::jsonb ELSE 'null'::jsonb END) ORDER BY ord) INTO result FROM jsonb_array_elements_text(j->'addresses') WITH ORDINALITY x(v,ord);
  BEGIN PERFORM public.amimaper_finish_upload_batch(op,claim,token,cursor_value,'[]'); RAISE EXCEPTION 'Partial result accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  cursor_value:=public.amimaper_finish_upload_batch(op,claim,token,cursor_value,result);
  BEGIN PERFORM public.amimaper_finish_upload_batch(op,claim,token,cursor_value,result); RAISE EXCEPTION 'Replay accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  n:=n+1;
 END LOOP;
 IF cursor_value<>371 OR n<>11 THEN RAISE EXCEPTION 'Incorrect large job completion'; END IF;
 PERFORM public.amimaper_init_upload_batches('70000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002','["expired fixture"]');
 PERFORM public.amimaper_claim_upload_batch('70000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002','72000000-0000-0000-0000-000000000002');
END $$;
RESET ROLE;
UPDATE amimaper_private.upload_batch_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE operation_id='70000000-0000-0000-0000-000000000002';
SET ROLE service_role;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_claim_upload_batch('70000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002',gen_random_uuid()); RAISE EXCEPTION 'Expired batch takeover allowed'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_batch('70000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002','72000000-0000-0000-0000-000000000002',0,'[{"address":"expired fixture","entry":null}]'); RAISE EXCEPTION 'Expired result accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 IF public.amimaper_upload_batch_progress('70000000-0000-0000-0000-000000000001') IS DISTINCT FROM '{"processed":371,"total":371,"status":"batches_complete"}'::jsonb THEN RAISE EXCEPTION 'Progress mismatch'; END IF;
 IF public.amimaper_upload_batch_progress('70000000-0000-0000-0000-000000000002')->>'status'<>'needs_review' THEN RAISE EXCEPTION 'Expired status mismatch'; END IF;
 BEGIN PERFORM public.amimaper_claim_upload_batch('70000000-0000-0000-0000-000000000001','71000000-0000-0000-0000-000000000001',gen_random_uuid()); RAISE EXCEPTION 'Browser batch allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal1","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_upload_batch_progress('70000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'MFA bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
CREATE TEMP TABLE batch_after AS
 SELECT 'meters'::text source,to_jsonb(m) row_data FROM public.meters m
 UNION ALL SELECT 'excel_files',to_jsonb(e) FROM public.excel_files e
 UNION ALL SELECT 'objects',to_jsonb(o) FROM storage.objects o
 UNION ALL SELECT 'users',to_jsonb(u) FROM public.users u
 UNION ALL SELECT 'custom_markers',to_jsonb(c) FROM public.custom_markers c;
DO $$ BEGIN
 IF EXISTS(SELECT * FROM batch_before EXCEPT ALL SELECT * FROM batch_after) OR EXISTS(SELECT * FROM batch_after EXCEPT ALL SELECT * FROM batch_before) THEN RAISE EXCEPTION 'Existing data changed'; END IF;
 IF (SELECT count(*) FROM amimaper_private.upload_batch_addresses WHERE operation_id='70000000-0000-0000-0000-000000000001' AND attempted)<>371 THEN RAISE EXCEPTION 'Lost batch results'; END IF;
END $$;
\echo PASS durable 371-address queue, 35-address batches, progress, stale/expired denial and preserved existing data
