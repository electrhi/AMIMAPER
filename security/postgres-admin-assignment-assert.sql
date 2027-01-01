\set ON_ERROR_STOP on
-- auth.jwt is provided by Supabase; this is the disposable SQL fixture equivalent.
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
INSERT INTO storage.objects VALUES ('excels','assignment-fixture.xlsx'),('excels','not-ready.xlsx');
INSERT INTO amimaper_private.meter_inventory VALUES('assignment-fixture.xlsx','001','가상',false,36,127);
GRANT EXECUTE ON FUNCTION public.amimaper_admin_assign_file(text,text,text) TO authenticated;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','a.xlsx','assignment-fixture.xlsx'); RAISE EXCEPTION 'Worker assigned file'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal1"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','a.xlsx','assignment-fixture.xlsx'); RAISE EXCEPTION 'MFA bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_assign_file('admin','a.xlsx','assignment-fixture.xlsx'); RAISE EXCEPTION 'Admin target allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','a.xlsx','not-ready.xlsx'); RAISE EXCEPTION 'Unready file allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','wrong.xlsx','assignment-fixture.xlsx'); RAISE EXCEPTION 'Stale update allowed'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','a.xlsx','missing.xlsx'); RAISE EXCEPTION 'Missing file allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.users SET data_file='assignment-fixture.xlsx' WHERE id='modem'; RAISE EXCEPTION 'Direct update allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT public.amimaper_admin_assign_file('modem','a.xlsx','assignment-fixture.xlsx');
SELECT public.amimaper_admin_assign_file('modem','assignment-fixture.xlsx','assignment-fixture.xlsx');
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE data_file='assignment-fixture.xlsx') THEN RAISE EXCEPTION 'Profile stale'; END IF;
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx') THEN RAISE EXCEPTION 'Old file still accessible'; END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='assignment-fixture.xlsx') THEN RAISE EXCEPTION 'New file inaccessible'; END IF;
 BEGIN PERFORM public.amimaper_save_status('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false); RAISE EXCEPTION 'Old file write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT public.amimaper_admin_assign_file('modem','assignment-fixture.xlsx','EMPTY');
RESET ROLE;
DO $$ BEGIN
 IF (SELECT data_file FROM public.users WHERE id='modem') IS DISTINCT FROM '' THEN RAISE EXCEPTION 'Unassignment failed'; END IF;
 IF (SELECT count(*) FROM amimaper_private.assignment_audit)<>2 THEN RAISE EXCEPTION 'Unexpected audit count'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.assignment_audit WHERE actor_id='admin' AND target_id='modem' AND old_file='a.xlsx' AND new_file='assignment-fixture.xlsx') THEN RAISE EXCEPTION 'Audit missing'; END IF;
END $$;
SET ROLE anon;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','','assignment-fixture.xlsx'); RAISE EXCEPTION 'Anonymous allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
\echo PASS admin MFA assignment stale-write protection audit and RLS transition
