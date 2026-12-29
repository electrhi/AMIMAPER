\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_begin_upload_dispatch(uuid,uuid),public.amimaper_finish_upload_dispatch(uuid,uuid,boolean) TO service_role;
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_begin_upload_dispatch('80000000-0000-0000-0000-000000000001',gen_random_uuid()); RAISE EXCEPTION 'Browser dispatch allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE op uuid:='80000000-0000-0000-0000-000000000001'; token uuid:='84000000-0000-0000-0000-000000000001'; second uuid:='84000000-0000-0000-0000-000000000002'; BEGIN
 IF NOT public.amimaper_begin_upload_dispatch(op,token) THEN RAISE EXCEPTION 'Dispatch not reserved'; END IF;
 BEGIN PERFORM public.amimaper_begin_upload_dispatch(op,second); RAISE EXCEPTION 'Concurrent dispatch accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_upload_dispatch(op,second,false); RAISE EXCEPTION 'Wrong token released'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 IF NOT public.amimaper_finish_upload_dispatch(op,token,false) THEN RAISE EXCEPTION 'Release failed'; END IF;
 BEGIN PERFORM public.amimaper_finish_upload_dispatch(op,token,false); RAISE EXCEPTION 'Replay released'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_begin_upload_dispatch(op,token); RAISE EXCEPTION 'Same invocation reused'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 IF NOT public.amimaper_begin_upload_dispatch(op,second) THEN RAISE EXCEPTION 'Next confirmed invocation denied'; END IF;
 IF NOT public.amimaper_finish_upload_dispatch(op,second,true) THEN RAISE EXCEPTION 'Review transition failed'; END IF;
 BEGIN PERFORM public.amimaper_begin_upload_dispatch(op,gen_random_uuid()); RAISE EXCEPTION 'Review bypass'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.upload_dispatch WHERE operation_id='80000000-0000-0000-0000-000000000001' AND state='needs_review') THEN RAISE EXCEPTION 'Durable review missing'; END IF;
END $$;
\echo PASS server-only durable dispatch exclusion, exact invocation release and review persistence
