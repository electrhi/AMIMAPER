-- REVIEW ONLY: requires Supabase Storage schema compatibility and explicit approval.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE FUNCTION amimaper_private.storage_inventory_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE names text[]:=ARRAY[]::text[]; n text; f text;
BEGIN
 IF TG_OP <> 'INSERT' THEN
  IF OLD.bucket_id='excels' THEN names:=array_append(names,OLD.name); END IF;
 END IF;
 IF TG_OP <> 'DELETE' THEN
  IF NEW.bucket_id='excels' THEN names:=array_append(names,NEW.name); END IF;
 END IF;
 FOR f IN SELECT DISTINCT regexp_replace(v,'^geoCache_(.+[.]xlsx?)[.]json$','\1','i') FROM unnest(names) v ORDER BY 1 LOOP
  IF f ~* '^[^/]+[.]xlsx?$' AND f !~* '^geoCache_' THEN
   PERFORM public.amimaper_begin_inventory(f);
  END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.storage_inventory_changed() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER amimaper_storage_inventory_changed AFTER INSERT OR UPDATE OR DELETE ON storage.objects
FOR EACH ROW EXECUTE FUNCTION amimaper_private.storage_inventory_changed();
ROLLBACK;
