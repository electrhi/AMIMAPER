\set ON_ERROR_STOP on
INSERT INTO amimaper_private.auth_links SELECT * FROM saved_links;
UPDATE public.users SET can_view_others=true, info='ON', password='fixture-secret' WHERE id='meter';
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.amimaper_auth_profile())<>1 OR NOT EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE id='meter' AND data_file='a.xlsx' AND worker_type='계기작업자' AND can_view_others AND info='ON') THEN RAISE EXCEPTION 'Profile identity mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile() WHERE to_jsonb(amimaper_auth_profile) ? 'password') THEN RAISE EXCEPTION 'Password exposed'; END IF;
 BEGIN PERFORM public.amimaper_admin_locations(); RAISE EXCEPTION 'Worker became administrator'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000099',false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.amimaper_auth_profile()) THEN RAISE EXCEPTION 'Unlinked profile visible'; END IF; END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_auth_profile(); RAISE EXCEPTION 'Anonymous profile allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO public.users(id,data_file,worker_type) VALUES('rename_fixture','a.xlsx','모뎀작업자'),('delete_fixture','a.xlsx','모뎀작업자');
INSERT INTO amimaper_private.auth_links(auth_user_id,legacy_user_id) VALUES('00000000-0000-0000-0000-000000000090','rename_fixture'),('00000000-0000-0000-0000-000000000091','delete_fixture');
UPDATE public.users SET id='renamed_fixture' WHERE id='rename_fixture';
DELETE FROM public.users WHERE id='delete_fixture';
DO $$ BEGIN IF EXISTS(SELECT 1 FROM amimaper_private.auth_links WHERE auth_user_id IN ('00000000-0000-0000-0000-000000000090','00000000-0000-0000-0000-000000000091')) THEN RAISE EXCEPTION 'Stale identity link'; END IF; END $$;
\echo PASS actual PostgreSQL profile identity and link lifecycle
