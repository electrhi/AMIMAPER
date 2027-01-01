\set ON_ERROR_STOP on
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','{"aal":"aal1","session_id":"10000000-0000-0000-0000-000000000001"}',false);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE id='meter') OR NOT EXISTS(SELECT 1 FROM public.users WHERE id='meter') OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx') THEN RAISE EXCEPTION 'Valid session denied'; END IF;
END $$;
SELECT public.amimaper_marker_write('a.xlsx','10000000-0000-0000-0000-000000000111',36,127,'session fixture');
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000004"}',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) OR EXISTS(SELECT 1 FROM public.users) OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels') THEN RAISE EXCEPTION 'Foreign session accepted'; END IF;
END $$;
SELECT set_config('request.jwt.claims','{"session_id":"invalid"}',false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) THEN RAISE EXCEPTION 'Invalid session accepted'; END IF; END $$;
SELECT set_config('request.jwt.claims','{}',false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) THEN RAISE EXCEPTION 'Missing session accepted'; END IF; END $$;
RESET ROLE;
DELETE FROM auth.sessions WHERE id='10000000-0000-0000-0000-000000000001';
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"aal":"aal1","session_id":"10000000-0000-0000-0000-000000000001"}',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) OR EXISTS(SELECT 1 FROM public.users) OR EXISTS(SELECT 1 FROM public.meters) OR EXISTS(SELECT 1 FROM public.custom_markers) OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels') THEN RAISE EXCEPTION 'Revoked session read allowed'; END IF;
 BEGIN PERFORM public.amimaper_marker_delete('a.xlsx','10000000-0000-0000-0000-000000000111'); RAISE EXCEPTION 'Revoked marker write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_save_status('a.xlsx','[{"meter_id":"003","address":"신규","lat":36,"lng":127}]','불가',false); RAISE EXCEPTION 'Revoked status write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO auth.sessions VALUES('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001');
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002"}',false);
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE id='meter') OR NOT EXISTS(SELECT 1 FROM public.custom_markers WHERE id='10000000-0000-0000-0000-000000000111') THEN RAISE EXCEPTION 'New session denied'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT set_config('request.jwt.claims','{"aal":"aal2","session_id":"10000000-0000-0000-0000-000000000004"}',false);
SELECT count(*) FROM public.amimaper_admin_locations();
RESET ROLE;
DELETE FROM auth.sessions WHERE id='10000000-0000-0000-0000-000000000004';
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_admin_locations(); RAISE EXCEPTION 'Revoked admin read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_assign_file('modem','',''); RAISE EXCEPTION 'Revoked admin assignment allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_edit_profile('modem','{}','{}'); RAISE EXCEPTION 'Revoked admin edit allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
\echo PASS revoked sessions denied across profile RLS Storage and worker/admin RPCs; fresh login allowed
