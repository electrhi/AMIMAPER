\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_upload_next_step(uuid) TO service_role;
-- Prior fixtures contain a registered and an expired in-flight operation.
SET ROLE service_role;
DO $$ BEGIN
 IF public.amimaper_upload_next_step('70000000-0000-0000-0000-000000000001') IS DISTINCT FROM '{"step":"registered"}'::jsonb THEN RAISE EXCEPTION 'Registered state mismatch'; END IF;
 IF public.amimaper_upload_next_step('70000000-0000-0000-0000-000000000002') IS DISTINCT FROM '{"step":"needs_review"}'::jsonb THEN RAISE EXCEPTION 'Uncertain batch redispatched'; END IF;
END $$;
RESET ROLE;
INSERT INTO amimaper_private.upload_stages(operation_id,actor_auth_id,actor_session_id,actor_id,file_name,expected_bytes,storage_path,expires_at)
VALUES('80000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000014','admin','pipeline.xlsx',100,'incoming/secure/80000000-0000-0000-0000-000000000001.xlsx',clock_timestamp()+interval '15 minutes');
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_upload_next_step('80000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Browser dispatch allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN IF public.amimaper_upload_next_step('80000000-0000-0000-0000-000000000001')->>'step'<>'awaiting_upload' THEN RAISE EXCEPTION 'Unconfirmed upload selected'; END IF; END $$;
RESET ROLE;
UPDATE amimaper_private.upload_stages SET staged_at=clock_timestamp() WHERE operation_id='80000000-0000-0000-0000-000000000001';
INSERT INTO storage.objects VALUES('excels','incoming/secure/80000000-0000-0000-0000-000000000001.xlsx');
SET ROLE service_role;
DO $$ DECLARE op uuid:='80000000-0000-0000-0000-000000000001'; v uuid:='81000000-0000-0000-0000-000000000001'; p uuid:='82000000-0000-0000-0000-000000000001'; BEGIN
 IF public.amimaper_upload_next_step(op)->>'step'<>'validate' THEN RAISE EXCEPTION 'Validation missing'; END IF;
 PERFORM public.amimaper_claim_upload_validation(op,v);
 IF public.amimaper_upload_next_step(op)->>'step'<>'needs_review' THEN RAISE EXCEPTION 'Validation replay'; END IF;
 PERFORM public.amimaper_finish_upload_validation(op,v,'validated',100,repeat('a',64),1);
 IF public.amimaper_upload_next_step(op)->>'step'<>'initialize' THEN RAISE EXCEPTION 'Init missing'; END IF;
 PERFORM public.amimaper_claim_upload_preparation(op,p);
 IF public.amimaper_upload_next_step(op)->>'step'<>'needs_review' THEN RAISE EXCEPTION 'Partial init replay'; END IF;
 PERFORM public.amimaper_init_upload_batches(op,p,'[]');
 IF public.amimaper_upload_next_step(op) IS DISTINCT FROM jsonb_build_object('step','finalize','claim_id',p) THEN RAISE EXCEPTION 'Zero-address queue not finalized'; END IF;
 PERFORM public.amimaper_claim_upload_finalization(op,p,'83000000-0000-0000-0000-000000000001');
 IF public.amimaper_upload_next_step(op)->>'step'<>'needs_review' THEN RAISE EXCEPTION 'Final replay'; END IF;
END $$;
RESET ROLE;
\echo PASS trusted pipeline step selection, registered terminal state, zero-address queue and ambiguous-step denial
