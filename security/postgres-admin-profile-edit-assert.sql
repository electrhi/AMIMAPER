\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_admin_edit_profile(text,jsonb,jsonb) TO authenticated;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem','{}','{}'); RAISE EXCEPTION 'Worker edit allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal1"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem','{}','{}'); RAISE EXCEPTION 'MFA bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',false);
DO $$ DECLARE old jsonb:='{"worker_type":"모뎀작업자","can_view_others":null,"Group":null,"category":null}'; next jsonb:='{"worker_type":"계기작업자","can_view_others":false,"Group":7,"category":2}'; BEGIN
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem',old,next||'{"password":"fixture"}'); RAISE EXCEPTION 'Password write allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem',old,next||'{"worker_type":"관리자"}'); RAISE EXCEPTION 'Escalation allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem',old,next||'{"worker_type":"개통","can_view_others":true}'); RAISE EXCEPTION 'Ambiguous role allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.amimaper_admin_edit_profile('modem',old,next) IS DISTINCT FROM next THEN RAISE EXCEPTION 'Edit failed'; END IF;
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem',old,next); RAISE EXCEPTION 'Stale edit allowed'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM public.amimaper_admin_edit_profile('modem',next,next);
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE worker_type='계기작업자' AND "Group"=7 AND category=2 AND data_file='') THEN RAISE EXCEPTION 'Profile mismatch'; END IF;
 BEGIN PERFORM public.amimaper_admin_locations(); RAISE EXCEPTION 'Worker elevated'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM amimaper_private.profile_edit_audit)<>1 THEN RAISE EXCEPTION 'Audit mismatch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.auth_links WHERE legacy_user_id='modem' AND auth_user_id='00000000-0000-0000-0000-000000000002') THEN RAISE EXCEPTION 'Identity link changed'; END IF;
 IF (SELECT password FROM public.users WHERE id='modem') IS NOT NULL THEN RAISE EXCEPTION 'Password changed'; END IF;
END $$;
SET ROLE anon;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem','{}','{}'); RAISE EXCEPTION 'Anonymous allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
\echo PASS admin MFA profile edit, stale update, identity preservation and audit
