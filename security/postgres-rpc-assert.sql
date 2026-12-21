\set ON_ERROR_STOP on
DO $$ BEGIN
 IF has_function_privilege('anon','public.amimaper_save_status(text,jsonb,text,boolean)','EXECUTE') OR has_function_privilege('authenticated','public.amimaper_publish_inventory(text,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Unsafe grants'; END IF;
END $$;
-- Grant only in fixture; candidate intentionally ships without client grants.
GRANT EXECUTE ON FUNCTION public.amimaper_save_status(text,jsonb,text,boolean) TO authenticated;
SET ROLE service_role;
SELECT set_config('fixture.generation',public.amimaper_begin_inventory('a.xlsx')::text,false);
SELECT public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"001","address":"가상","no_coord":false,"lat":36,"lng":127},{"meter_id":"002","address":"미좌표","no_coord":true}]');
RESET ROLE;
CREATE FUNCTION public.expect_denied(f text, rows jsonb, st text, nc boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN PERFORM public.amimaper_save_status(f,rows,st,nc); EXCEPTION WHEN insufficient_privilege THEN RETURN; END;
 RAISE EXCEPTION 'Expected denial';
END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','교체',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"002","address":"미좌표"}]','완료',true);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상"}]','완료',true);
SELECT public.expect_denied('b.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','교체',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":37,"lng":127}]','교체',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"999","address":"가상","lat":36,"lng":127}]','교체',false);
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','교체',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127},{"meter_id":"999","address":"가상","lat":36,"lng":127}]','불가',false);
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.meters)<>2 OR NOT EXISTS(SELECT 1 FROM public.meters WHERE meter_id='001' AND status='완료' AND user_id='modem') OR NOT EXISTS(SELECT 1 FROM public.meters WHERE meter_id='002' AND lat IS NULL AND lng IS NULL AND status='완료') THEN RAISE EXCEPTION 'UPSERT or rollback failed'; END IF;
END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','불가',false);
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','미방문',false);
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false);
SELECT set_config('request.jwt.claim.sub','',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false);
RESET ROLE;
SET ROLE service_role;
SELECT set_config('fixture.generation',public.amimaper_begin_inventory('a.xlsx')::text,false);
SELECT public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]');
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"004","address":"중복","no_coord":false,"lat":36,"lng":127},{"meter_id":"004","address":"중복","no_coord":false,"lat":36,"lng":127}]'); EXCEPTION WHEN unique_violation THEN RETURN; END;
 RAISE EXCEPTION 'Expected duplicate rejection';
END $$;
RESET ROLE;
DO $$ BEGIN IF (SELECT count(*) FROM amimaper_private.meter_inventory)<>1 OR NOT EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE meter_id='003') THEN RAISE EXCEPTION 'Inventory rollback failed'; END IF; END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"001","address":"가상","lat":36,"lng":127}]','완료',false);
SELECT * FROM public.amimaper_save_status('a.xlsx','[{"meter_id":"003","address":"신규","lat":36,"lng":127}]','완료',false);
RESET ROLE;
\echo PASS actual PostgreSQL status RPC authorization and atomicity
SET ROLE service_role;
SELECT set_config('fixture.old_generation',current_setting('fixture.generation'),false);
SELECT set_config('fixture.generation',public.amimaper_begin_inventory('a.xlsx')::text,false);
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_publish_generation('a.xlsx',current_setting('fixture.old_generation')::bigint,'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]'); EXCEPTION WHEN insufficient_privilege THEN RETURN; END;
 RAISE EXCEPTION 'Stale generation accepted';
END $$;
SELECT public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]');
RESET ROLE;
\echo PASS stale inventory generation rejected
