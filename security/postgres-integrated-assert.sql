\set ON_ERROR_STOP on
GRANT EXECUTE ON FUNCTION public.amimaper_marker_write(text,uuid,double precision,double precision,text),public.amimaper_marker_delete(text,uuid),public.amimaper_admin_locations() TO authenticated;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT public.amimaper_marker_write('a.xlsx','10000000-0000-0000-0000-000000000001',36,127,'가상 메모');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.users)<>1 OR (SELECT count(*) FROM storage.objects WHERE bucket_id='excels')<>2 THEN RAISE EXCEPTION 'RLS read scope'; END IF;
 BEGIN UPDATE public.meters SET status='완료'; RAISE EXCEPTION 'Direct update allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN DELETE FROM public.custom_markers; RAISE EXCEPTION 'Direct delete allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM password FROM public.users; RAISE EXCEPTION 'Password exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM * FROM public.user_last_locations; RAISE EXCEPTION 'View exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.amimaper_admin_locations(); RAISE EXCEPTION 'Worker location access'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
SELECT public.amimaper_marker_write('a.xlsx','10000000-0000-0000-0000-000000000001',36,127,'공유 수정');
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.custom_markers WHERE text='공유 수정') THEN RAISE EXCEPTION 'Shared edit failed'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.custom_markers) OR EXISTS(SELECT 1 FROM public.meters) THEN RAISE EXCEPTION 'Cross-file read'; END IF;
 BEGIN PERFORM public.amimaper_marker_write('b.xlsx','10000000-0000-0000-0000-000000000001',36,127,'위조'); RAISE EXCEPTION 'Cross-file edit'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT public.amimaper_marker_delete('b.xlsx','10000000-0000-0000-0000-000000000001');
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.amimaper_admin_locations()) THEN RAISE EXCEPTION 'Admin locations missing'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.custom_markers WHERE text='공유 수정') THEN RAISE EXCEPTION 'Cross-file delete succeeded'; END IF; END $$;
SELECT public.amimaper_marker_delete('a.xlsx','10000000-0000-0000-0000-000000000001');
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.custom_markers) THEN RAISE EXCEPTION 'Shared delete failed'; END IF; END $$;
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"003","address":"신규","lat":36,"lng":127}]','불가',false);
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels') OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='other') THEN RAISE EXCEPTION 'Storage isolation failed'; END IF; END $$;
RESET ROLE;
\echo PASS integrated RLS marker location and storage policies
