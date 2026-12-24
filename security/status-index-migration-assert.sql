\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE public.meters(id serial PRIMARY KEY,data_file text,meter_id text,address text,status text,owner_id text,updated_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX meters_unique_idx ON public.meters(meter_id,address);
CREATE UNIQUE INDEX meters_unique_dataset ON public.meters(data_file,meter_id,address);
INSERT INTO public.meters(data_file,meter_id,address,status,owner_id) VALUES('old.xlsx','001','fixture','완료','owner'),('one.xlsx','002','fixture','완료','owner');
CREATE FUNCTION public.upsert_meters_admin(rows jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','pg_temp' AS $$ BEGIN INSERT INTO public.meters(meter_id,address,status,owner_id) SELECT value->>'meter_id',value->>'address',value->>'status',value->>'owner_id' FROM jsonb_array_elements(rows) ON CONFLICT(meter_id,address) DO UPDATE SET status=excluded.status; END $$;
REVOKE ALL ON FUNCTION public.upsert_meters_admin(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_meters_admin(jsonb) TO service_role;
\ir status-index-migration.sql
DO $$ BEGIN
 IF (SELECT count(*) FROM public.meters)<>2 OR NOT EXISTS(SELECT 1 FROM public.meters WHERE data_file='old.xlsx' AND status='완료' AND owner_id='owner') THEN RAISE EXCEPTION 'Existing row lost'; END IF;
END $$;
INSERT INTO public.meters(data_file,meter_id,address,status) VALUES('new.xlsx','001','fixture','불가') ON CONFLICT(data_file,meter_id,address) DO UPDATE SET status=excluded.status;
SET ROLE service_role;
SELECT public.upsert_meters_admin('[{"meter_id":"002","address":"fixture","status":"불가","owner_id":"not-overwritten"}]');
SELECT public.upsert_meters_admin('[{"meter_id":"003","address":"fixture","status":"완료","owner_id":"legacy"}]');
SELECT public.upsert_meters_admin('[{"meter_id":"003","address":"fixture","status":"불가"}]');
DO $$ BEGIN
 BEGIN PERFORM public.upsert_meters_admin('[{"meter_id":"001","address":"fixture","status":"미방문"}]'); RAISE EXCEPTION 'Ambiguous request allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
SELECT public.upsert_meters_admin('[{"data_file":"new.xlsx","meter_id":"001","address":"fixture","status":"완료"}]');
RESET ROLE;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.meters WHERE data_file='old.xlsx' AND meter_id='001' AND status='완료' AND owner_id='owner') OR NOT EXISTS(SELECT 1 FROM public.meters WHERE data_file='new.xlsx' AND meter_id='001' AND status='완료') OR NOT EXISTS(SELECT 1 FROM public.meters WHERE data_file='one.xlsx' AND meter_id='002' AND status='불가' AND owner_id='owner') OR (SELECT count(*) FROM public.meters WHERE meter_id='003' AND data_file IS NULL AND status='불가' AND owner_id='legacy')<>1 OR (SELECT count(*) FROM public.meters)<>4 THEN RAISE EXCEPTION 'Compatibility failed'; END IF;
END $$;
SET ROLE anon;
DO $$ BEGIN
 BEGIN PERFORM public.upsert_meters_admin('[]'); RAISE EXCEPTION 'Anonymous RPC allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
\echo PASS exact status hotfix migration, row preservation, legacy RPC and scoped status isolation
