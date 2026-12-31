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
ROLLBACK;
