\set ON_ERROR_STOP on
INSERT INTO storage.objects VALUES ('excels','a.xlsx');
SET ROLE service_role;
SELECT set_config('fixture.generation',public.amimaper_begin_inventory('a.xlsx')::text,false);
SELECT public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]');
RESET ROLE;
UPDATE storage.objects SET name=name WHERE bucket_id='excels' AND name='a.xlsx';
DO $$ BEGIN IF EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Old inventory remains'; END IF; END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
SELECT public.expect_denied('a.xlsx','[{"meter_id":"003","address":"신규","lat":36,"lng":127}]','완료',false);
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN
 BEGIN PERFORM public.amimaper_publish_generation('a.xlsx',current_setting('fixture.generation')::bigint,'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]'); EXCEPTION WHEN insufficient_privilege THEN RETURN; END;
 RAISE EXCEPTION 'Old publication accepted';
END $$;
RESET ROLE;
\echo PASS synchronous Storage metadata invalidation

SELECT public.amimaper_publish_generation('a.xlsx',public.amimaper_begin_inventory('a.xlsx'),'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]');
BEGIN;
DELETE FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx';
DO $$ BEGIN IF EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Delete not invalidated'; END IF; END $$;
ROLLBACK;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Rollback lost inventory'; END IF; END $$;
UPDATE storage.objects SET name=name WHERE bucket_id='other';
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Other bucket affected'; END IF; END $$;
UPDATE storage.objects SET name=name WHERE bucket_id='excels' AND name='geoCache_a.xlsx.json';
DO $$ BEGIN IF EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Cache not invalidated'; END IF; END $$;
SELECT public.amimaper_publish_generation('a.xlsx',public.amimaper_begin_inventory('a.xlsx'),'[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]');
DELETE FROM storage.objects WHERE bucket_id='excels' AND name='a.xlsx';
DO $$ BEGIN IF EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file='a.xlsx') THEN RAISE EXCEPTION 'Committed delete not invalidated'; END IF; END $$;
\echo PASS Storage rollback delete cache and unrelated bucket
