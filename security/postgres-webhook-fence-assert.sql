\set ON_ERROR_STOP on
-- Fast PostgreSQL fixture, executed after all existing integrated assertions.
-- Storage metadata is synthetic; actual Storage/pg_net verification remains
-- in local-supabase-storage-event-check.cjs.
INSERT INTO storage.objects(bucket_id,name) VALUES ('excels','fence-fixture.xlsx');
DO $assert$
DECLARE r text; g text; before_g text;
BEGIN
 SELECT revision::text INTO r FROM amimaper_private.storage_webhook_outbox WHERE data_file='fence-fixture.xlsx';
 SELECT generation::text INTO before_g FROM amimaper_private.inventory_generation WHERE data_file='fence-fixture.xlsx';
 IF r IS DISTINCT FROM '1' OR before_g IS NULL THEN RAISE EXCEPTION 'Missing initial revision/generation'; END IF;
 g:=public.amimaper_webhook_generation('fence-fixture.xlsx',r);
 IF g IS DISTINCT FROM before_g THEN RAISE EXCEPTION 'Active generation not returned'; END IF;
 IF NOT public.amimaper_webhook_object_exists('fence-fixture.xlsx') THEN RAISE EXCEPTION 'Existing object not found'; END IF;
 IF public.amimaper_webhook_object_exists('fence-missing.xlsx') THEN RAISE EXCEPTION 'Absent object found'; END IF;
 IF public.amimaper_webhook_generation('fence-fixture.xlsx',r) IS DISTINCT FROM g THEN RAISE EXCEPTION 'Read-only fence changed'; END IF;
 IF (SELECT generation::text FROM amimaper_private.inventory_generation WHERE data_file='fence-fixture.xlsx') IS DISTINCT FROM g THEN RAISE EXCEPTION 'Resolver mutated generation'; END IF;
 FOR r IN SELECT unnest(ARRAY['','0','-1','01','1x','1.0',' 1','10000000000000000000']) LOOP
  BEGIN
   PERFORM public.amimaper_webhook_generation('fence-fixture.xlsx',r);
   RAISE EXCEPTION 'Invalid revision accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 END LOOP;
 BEGIN
  PERFORM public.amimaper_webhook_generation('fence-fixture.xlsx.bak','1');
  RAISE EXCEPTION 'Invalid filename accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM public.amimaper_webhook_generation('fence-fixture.xlsx','2');
  RAISE EXCEPTION 'Future revision accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM public.amimaper_webhook_generation('fence-missing.xlsx','1');
  RAISE EXCEPTION 'Unknown revision accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $assert$;
UPDATE storage.objects SET name=name WHERE bucket_id='excels' AND name='fence-fixture.xlsx';
DO $assert$
DECLARE g text; s text; role_name text;
BEGIN
 IF public.amimaper_webhook_generation('fence-fixture.xlsx','1') IS NOT NULL THEN RAISE EXCEPTION 'Superseded revision accepted'; END IF;
 g:=public.amimaper_webhook_generation('fence-fixture.xlsx','2');
 IF g IS NULL OR g IS DISTINCT FROM (SELECT generation::text FROM amimaper_private.inventory_generation WHERE data_file='fence-fixture.xlsx') THEN RAISE EXCEPTION 'Current generation missing'; END IF;
 FOREACH s IN ARRAY ARRAY['done','exhausted','rejected'] LOOP
  UPDATE amimaper_private.storage_webhook_outbox SET state=s WHERE data_file='fence-fixture.xlsx';
  IF public.amimaper_webhook_generation('fence-fixture.xlsx','2') IS NOT NULL THEN RAISE EXCEPTION 'Terminal revision accepted'; END IF;
 END LOOP;
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','authenticator','service_role'] LOOP
  IF has_function_privilege(role_name,'public.amimaper_webhook_generation(text,text)','EXECUTE') IS DISTINCT FROM (role_name='service_role')
  OR has_function_privilege(role_name,'public.amimaper_webhook_object_exists(text)','EXECUTE') IS DISTINCT FROM (role_name='service_role') THEN RAISE EXCEPTION 'Unexpected resolver privilege'; END IF;
 END LOOP;
 UPDATE amimaper_private.storage_webhook_outbox SET state='pending' WHERE data_file='fence-fixture.xlsx';
END $assert$;
SET ROLE service_role;
DO $assert$ BEGIN
 IF public.amimaper_webhook_generation('fence-fixture.xlsx','2') IS NULL THEN RAISE EXCEPTION 'Service resolver unavailable'; END IF;
END $assert$;
RESET ROLE;
UPDATE storage.buckets SET public=true WHERE id='excels';
DO $assert$ BEGIN
 BEGIN
  PERFORM public.amimaper_webhook_generation('fence-fixture.xlsx','2');
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM='Private workbook bucket required' THEN RETURN; END IF;
  RAISE;
 END;
 RAISE EXCEPTION 'Public bucket accepted';
END $assert$;
UPDATE storage.buckets SET public=false WHERE id='excels';
\echo PASS actual PostgreSQL webhook resolver syntax, revision validation, terminal and stale no-op, service ACL and private bucket requirement
