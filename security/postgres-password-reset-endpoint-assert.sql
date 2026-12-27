\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_begin_password_reset_server(uuid,uuid,text,uuid),public.amimaper_password_reset_status_server(uuid,uuid,uuid) TO service_role;
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_begin_password_reset('modem','20000000-0000-0000-0000-000000000010'); RAISE EXCEPTION 'Old browser reservation allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_begin_password_reset_server('00000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000014','modem','20000000-0000-0000-0000-000000000010'); RAISE EXCEPTION 'Browser server RPC allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ DECLARE a uuid:='00000000-0000-0000-0000-000000000004'; sid uuid:='10000000-0000-0000-0000-000000000014'; op uuid:='20000000-0000-0000-0000-000000000010'; BEGIN
 BEGIN PERFORM public.amimaper_begin_password_reset_server(a,'10000000-0000-0000-0000-000000000004','modem',op); RAISE EXCEPTION 'Revoked session accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_begin_password_reset_server(a,'10000000-0000-0000-0000-000000000005','modem',op); RAISE EXCEPTION 'Foreign session accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.amimaper_begin_password_reset_server(a,sid,'modem',op) IS DISTINCT FROM '00000000-0000-0000-0000-000000000002'::uuid THEN RAISE EXCEPTION 'Wrong linked target'; END IF;
 IF public.amimaper_password_reset_status_server(a,sid,op)<>'pending_review' THEN RAISE EXCEPTION 'Pending status absent'; END IF;
 IF public.amimaper_password_reset_status_server(a,sid,'20000000-0000-0000-0000-000000000099')<>'not_found' THEN RAISE EXCEPTION 'Unknown operation visible'; END IF;
 PERFORM public.amimaper_finish_password_reset(op,'00000000-0000-0000-0000-000000000002');
 IF public.amimaper_password_reset_status_server(a,sid,op)<>'completed' THEN RAISE EXCEPTION 'Completed status absent'; END IF;
END $$;
RESET ROLE;
-- Make the rate limit deterministic without altering real accounts.
INSERT INTO amimaper_private.password_reset_jobs(operation_id,actor_auth_id,actor_id,target_auth_id,target_id,completed_at)
SELECT ('20000000-0000-0000-0000-00000000002'||n)::uuid,'00000000-0000-0000-0000-000000000004','admin','00000000-0000-0000-0000-000000000002','modem',clock_timestamp() FROM generate_series(1,5) n;
SET ROLE service_role;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_begin_password_reset_server('00000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000014','modem','20000000-0000-0000-0000-000000000030'); RAISE EXCEPTION 'Rate limit bypass'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
\echo PASS server-only password reset reservation, session binding, operation status and rate limit
