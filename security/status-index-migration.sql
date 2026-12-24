-- Coordinated status persistence hotfix. Apply only to the reviewed AMIMAPER database.
-- No existing meter rows are changed. Old unscoped RPC requests remain compatible
-- while a key is unambiguous; ambiguous keys require an explicit data_file.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.meters IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF pg_get_indexdef('public.meters_unique_idx'::regclass) IS DISTINCT FROM 'CREATE UNIQUE INDEX meters_unique_idx ON public.meters USING btree (meter_id, address)'
 OR pg_get_indexdef('public.meters_unique_dataset'::regclass) IS DISTINCT FROM 'CREATE UNIQUE INDEX meters_unique_dataset ON public.meters USING btree (data_file, meter_id, address)'
 OR NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.meters_unique_dataset'::regclass AND indisvalid AND indisready)
 OR NOT has_function_privilege('service_role','public.upsert_meters_admin(jsonb)','EXECUTE')
 OR has_function_privilege('anon','public.upsert_meters_admin(jsonb)','EXECUTE')
 OR has_function_privilege('authenticated','public.upsert_meters_admin(jsonb)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected schema or RPC permissions'; END IF;
END $$;
CREATE TEMP TABLE status_hotfix_before ON COMMIT DROP AS
 SELECT count(*) AS n, md5(coalesce(string_agg(md5(to_jsonb(m)::text),'' ORDER BY id),'')) AS digest FROM public.meters m;

CREATE INDEX meters_meter_address_lookup_idx ON public.meters(meter_id,address);
CREATE UNIQUE INDEX meters_unscoped_unique_idx ON public.meters(meter_id,address) WHERE data_file IS NULL;
DROP INDEX public.meters_unique_idx;

CREATE OR REPLACE FUNCTION public.upsert_meters_admin(rows jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
SET lock_timeout TO '3s'
AS $function$
DECLARE item jsonb; mid text; addr text; file_name text; n bigint; target_id integer;
BEGIN
 -- Serialize the rarely used legacy resolver with all meter writes so a
 -- previously unique match cannot become ambiguous between lookup and update.
 LOCK TABLE public.meters IN SHARE ROW EXCLUSIVE MODE;
 FOR item IN SELECT value FROM jsonb_array_elements(rows) LOOP
  mid:=item->>'meter_id'; addr:=item->>'address'; file_name:=item->>'data_file';
  IF file_name IS NOT NULL AND btrim(file_name)<>'' THEN
   INSERT INTO public.meters(data_file,meter_id,address,status,owner_id)
   VALUES(file_name,mid,addr,item->>'status',item->>'owner_id')
   ON CONFLICT(data_file,meter_id,address) DO UPDATE SET status=excluded.status;
  ELSE
   SELECT count(*),min(id) INTO n,target_id FROM public.meters WHERE meter_id=mid AND address=addr;
   IF n>1 THEN RAISE EXCEPTION 'Ambiguous meter: data_file is required' USING ERRCODE='22023'; END IF;
   IF n=1 THEN UPDATE public.meters SET status=item->>'status' WHERE id=target_id;
   ELSE
    INSERT INTO public.meters(meter_id,address,status,owner_id)
    VALUES(mid,addr,item->>'status',item->>'owner_id');
   END IF;
  END IF;
 END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.upsert_meters_admin(jsonb) FROM PUBLIC,anon,authenticated;
DO $$ DECLARE prior record; actual record; BEGIN
 SELECT * INTO prior FROM pg_temp.status_hotfix_before;
 SELECT count(*) AS n,md5(coalesce(string_agg(md5(to_jsonb(m)::text),'' ORDER BY id),'')) AS digest INTO actual FROM public.meters m;
 IF prior.n IS DISTINCT FROM actual.n OR prior.digest IS DISTINCT FROM actual.digest THEN RAISE EXCEPTION 'Existing meter rows changed'; END IF;
 IF NOT has_function_privilege('service_role','public.upsert_meters_admin(jsonb)','EXECUTE') OR has_function_privilege('anon','public.upsert_meters_admin(jsonb)','EXECUTE') OR has_function_privilege('authenticated','public.upsert_meters_admin(jsonb)','EXECUTE') THEN RAISE EXCEPTION 'RPC privilege changed'; END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
