-- REVIEW ONLY: authoritative object existence for the trusted webhook worker.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $guard$;
CREATE FUNCTION public.amimaper_webhook_object_exists(p_name text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF p_name IS NULL OR octet_length(p_name)>255 OR strpos(p_name,chr(92))>0
 OR p_name ~ '[[:cntrl:]/]' OR NOT (p_name ~* '^[^/]+[.]xlsx?$' OR p_name ~* '^geoCache_[^/]+[.]xlsx?[.]json$')
 THEN RAISE EXCEPTION 'Invalid webhook object' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='excels' AND public=false)
 THEN RAISE EXCEPTION 'Private workbook bucket required'; END IF;
 RETURN EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=p_name);
END $body$;
REVOKE ALL ON FUNCTION public.amimaper_webhook_object_exists(text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_webhook_object_exists(text) TO service_role;
-- Read-only fence. One statement observes the outbox revision and generation
-- from the same committed snapshot. No row or advisory lock is held here.
CREATE FUNCTION public.amimaper_webhook_generation(p_file text,p_revision text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE current_revision bigint; current_state text; current_generation bigint; requested bigint;
BEGIN
 IF p_file IS NULL OR octet_length(p_file)>220 OR strpos(p_file,chr(92))>0 OR p_file ~ '[[:cntrl:]/]'
 OR p_file !~* '^[^/]+[.]xlsx?$' OR p_file ~* '^geoCache_'
 OR p_revision IS NULL OR p_revision !~ '^[1-9][0-9]{0,18}$'
 THEN RAISE EXCEPTION 'Invalid webhook version' USING ERRCODE='22023'; END IF;
 requested:=p_revision::bigint;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='excels' AND public=false)
 THEN RAISE EXCEPTION 'Private workbook bucket required'; END IF;
 SELECT q.revision,q.state,g.generation INTO current_revision,current_state,current_generation
 FROM amimaper_private.storage_webhook_outbox q
 LEFT JOIN amimaper_private.inventory_generation g ON g.data_file=q.data_file
 WHERE q.data_file=p_file;
 IF NOT FOUND OR requested>current_revision THEN RAISE EXCEPTION 'Unknown webhook version' USING ERRCODE='22023'; END IF;
 IF requested<current_revision OR current_state IN ('done','exhausted','rejected') THEN RETURN NULL; END IF;
 IF current_generation IS NULL OR current_generation<1 THEN RAISE EXCEPTION 'Missing inventory generation'; END IF;
 RETURN current_generation::text;
END $body$;
REVOKE ALL ON FUNCTION public.amimaper_webhook_generation(text,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_webhook_generation(text,text) TO service_role;
ROLLBACK;
