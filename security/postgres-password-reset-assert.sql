\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_begin_password_reset(text,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_finish_password_reset(uuid,uuid) TO service_role;
INSERT INTO auth.sessions(id,user_id,created_at) VALUES
 ('10000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000004',clock_timestamp());
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000002"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_begin_password_reset('modem','20000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Worker reset allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal1","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_begin_password_reset('meter','20000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'MFA bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000014"}',false);
DO $$ BEGIN
 IF public.amimaper_begin_password_reset('meter','20000000-0000-0000-0000-000000000001') IS DISTINCT FROM '00000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION 'Wrong target'; END IF;
 BEGIN PERFORM public.amimaper_begin_password_reset('meter','20000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'Concurrent reset accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN PERFORM public.amimaper_finish_password_reset('20000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Browser finalized'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002"}',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) OR EXISTS(SELECT 1 FROM public.users) OR EXISTS(SELECT 1 FROM public.meters) OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels') THEN RAISE EXCEPTION 'Pending reset read allowed'; END IF;
 BEGIN PERFORM public.amimaper_marker_delete('a.xlsx','10000000-0000-0000-0000-000000000111'); RAISE EXCEPTION 'Pending reset write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- A session created during the reset must also be denied after completion.
INSERT INTO auth.sessions(id,user_id,created_at) VALUES ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001',clock_timestamp());
SET ROLE service_role;
SELECT public.amimaper_finish_password_reset('20000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001');
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_finish_password_reset('20000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'Replay accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO auth.sessions(id,user_id,created_at) VALUES ('10000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000001',clock_timestamp()+interval '1 millisecond');
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002"}',false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) THEN RAISE EXCEPTION 'Old session accepted'; END IF; END $$;
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000003"}',false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) THEN RAISE EXCEPTION 'During-reset session accepted'; END IF; END $$;
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000005"}',false);
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE id='meter') OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx') THEN RAISE EXCEPTION 'Fresh session denied'; END IF; END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM amimaper_private.password_reset_jobs WHERE completed_at IS NOT NULL)<>1 OR (SELECT password FROM public.users WHERE id='meter') IS DISTINCT FROM 'fixture-secret' THEN RAISE EXCEPTION 'Audit or legacy credential changed'; END IF;
END $$;
\echo PASS password reset gate pending denial, old session cutoff, server-only completion and audit
