-- REVIEW ONLY. Requires auth profile lifecycle, secured users and RLS cutover.
-- Trusted inventory must be published by a server-only importer after file validation.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
 RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE FUNCTION amimaper_private.work_actor(p_file text DEFAULT NULL)
RETURNS public.users LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users;
BEGIN
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l
 ON l.legacy_user_id=u.id WHERE l.auth_user_id=auth.uid() FOR SHARE OF u,l;
 IF NOT FOUND OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 IF p_file IS NOT NULL AND (a.data_file IS DISTINCT FROM p_file OR btrim(p_file)='' OR lower(btrim(p_file)) IN ('empty','null','none','-')) THEN
 RAISE EXCEPTION 'Assignment changed' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.work_actor(text) FROM PUBLIC,anon,authenticated;
CREATE TABLE amimaper_private.meter_inventory (
 data_file text NOT NULL, meter_id text NOT NULL, address text NOT NULL,
 no_coord boolean NOT NULL, lat double precision, lng double precision,
 CHECK ((no_coord AND lat IS NULL AND lng IS NULL) OR (NOT no_coord AND lat IS NOT NULL AND lng IS NOT NULL AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)), PRIMARY KEY(data_file,meter_id,address)
);
ALTER TABLE amimaper_private.meter_inventory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.meter_inventory FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.amimaper_publish_inventory(p_file text,p_rows jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_file IS NULL OR btrim(p_file)='' OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid inventory'; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500000 THEN RAISE EXCEPTION 'Invalid inventory size'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_file,0));
 DELETE FROM amimaper_private.meter_inventory WHERE data_file=p_file;
 INSERT INTO amimaper_private.meter_inventory(data_file,meter_id,address,no_coord,lat,lng)
 SELECT p_file,x.meter_id,x.address,x.no_coord,x.lat,x.lng FROM jsonb_to_recordset(p_rows) AS x(meter_id text,address text,no_coord boolean,lat double precision,lng double precision)
 WHERE x.meter_id<>'' AND x.address IS NOT NULL AND x.no_coord IS NOT NULL;
 IF (SELECT count(*) FROM amimaper_private.meter_inventory WHERE data_file=p_file)<>jsonb_array_length(p_rows) THEN RAISE EXCEPTION 'Invalid inventory row'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_publish_inventory(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_publish_inventory(text,jsonb) TO service_role;
CREATE FUNCTION public.amimaper_invalidate_inventory(p_file text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_file IS NULL OR btrim(p_file)='' THEN RAISE EXCEPTION 'Invalid file'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_file,0));
 DELETE FROM amimaper_private.meter_inventory WHERE data_file=p_file;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_invalidate_inventory(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_invalidate_inventory(text) TO service_role;
-- Versioned worker API. Every event starts a new generation; old workers cannot publish.
CREATE TABLE amimaper_private.inventory_generation(data_file text PRIMARY KEY,generation bigint NOT NULL);
ALTER TABLE amimaper_private.inventory_generation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.inventory_generation FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.amimaper_begin_inventory(p_file text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g bigint;
BEGIN
 PERFORM public.amimaper_invalidate_inventory(p_file);
 INSERT INTO amimaper_private.inventory_generation AS t VALUES(p_file,1)
 ON CONFLICT(data_file) DO UPDATE SET generation=t.generation+1 RETURNING generation INTO g;
 RETURN g;
END $$;
CREATE FUNCTION public.amimaper_publish_generation(p_file text,p_generation bigint,p_rows jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_file,0));
 IF p_generation IS NULL OR NOT EXISTS(SELECT 1 FROM amimaper_private.inventory_generation WHERE data_file=p_file AND generation=p_generation) THEN
 RAISE EXCEPTION 'Stale generation' USING ERRCODE='42501'; END IF;
 PERFORM public.amimaper_publish_inventory(p_file,p_rows);
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_inventory(text),public.amimaper_publish_generation(text,bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_begin_inventory(text),public.amimaper_publish_generation(text,bigint,jsonb) TO service_role;
-- Legacy publication functions are internal only after versioned cutover.
REVOKE EXECUTE ON FUNCTION public.amimaper_publish_inventory(text,jsonb),public.amimaper_invalidate_inventory(text) FROM service_role;
CREATE FUNCTION public.amimaper_save_status(p_file text,p_rows jsonb,p_status text,p_no_coord boolean)
RETURNS TABLE(meter_id text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
#variable_conflict use_column
DECLARE a public.users; r record; is_meter boolean; trusted_no_coord boolean; trusted_lat double precision; trusted_lng double precision;
BEGIN
 IF p_file IS NULL OR p_no_coord IS NULL THEN RAISE EXCEPTION 'Invalid input'; END IF;
 a:=amimaper_private.work_actor(p_file);
 IF a.worker_type IS NULL OR a.worker_type NOT IN ('계기작업자','모뎀작업자','관리자','개통') THEN RAISE EXCEPTION 'Unknown role' USING ERRCODE='42501'; END IF;
 is_meter:=a.worker_type IS NOT DISTINCT FROM '계기작업자';
 PERFORM pg_advisory_xact_lock(hashtextextended(p_file,0));
 IF p_status IS NULL OR NOT (p_status IN ('불가','미방문') OR
 (p_status='완료' AND (NOT is_meter OR p_no_coord)) OR
 (p_status='교체' AND is_meter AND NOT p_no_coord)) THEN RAISE EXCEPTION 'Forbidden status' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid rows'; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid batch size'; END IF;
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(meter_id text,address text,lat double precision,lng double precision)
 ORDER BY x.meter_id,x.address LOOP
 IF r.meter_id IS NULL OR btrim(r.meter_id)='' OR r.address IS NULL THEN RAISE EXCEPTION 'Invalid meter'; END IF;
 IF p_no_coord THEN
 IF r.lat IS NOT NULL OR r.lng IS NOT NULL THEN RAISE EXCEPTION 'Unexpected coordinates'; END IF;
 ELSE
 IF r.lat IS NULL OR r.lng IS NULL OR NOT (r.lat BETWEEN -90 AND 90 AND r.lng BETWEEN -180 AND 180) THEN RAISE EXCEPTION 'Invalid coordinates'; END IF;
 END IF;
 SELECT i.no_coord,i.lat,i.lng INTO trusted_no_coord,trusted_lat,trusted_lng FROM amimaper_private.meter_inventory i
 WHERE i.data_file=a.data_file AND i.meter_id=r.meter_id AND i.address=r.address;
 IF NOT FOUND OR trusted_no_coord IS DISTINCT FROM p_no_coord THEN RAISE EXCEPTION 'Inventory mismatch' USING ERRCODE='42501'; END IF;
 IF r.lat IS DISTINCT FROM trusted_lat OR r.lng IS DISTINCT FROM trusted_lng THEN RAISE EXCEPTION 'Coordinate mismatch' USING ERRCODE='42501'; END IF;
 INSERT INTO public.meters AS m(data_file,meter_id,address,status,user_id,lat,lng,updated_at)
 VALUES(a.data_file,r.meter_id,r.address,p_status,a.id,trusted_lat,trusted_lng,now())
 ON CONFLICT(data_file,meter_id,address) DO UPDATE SET status=excluded.status,user_id=excluded.user_id,lat=excluded.lat,lng=excluded.lng,updated_at=excluded.updated_at;
 RETURN QUERY SELECT r.meter_id;
 END LOOP;
END $$;
CREATE FUNCTION public.amimaper_marker_write(p_file text,p_id uuid,p_lat double precision,p_lng double precision,p_text text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; result uuid;
BEGIN
 IF p_file IS NULL OR p_id IS NULL OR p_lat IS NULL OR p_lng IS NULL OR NOT(p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180) OR length(coalesce(p_text,''))>10000 THEN RAISE EXCEPTION 'Invalid marker'; END IF;
 a:=amimaper_private.work_actor(p_file);
 INSERT INTO public.custom_markers AS m(id,data_file,lat,lng,text,created_by,updated_at)
 VALUES(p_id,a.data_file,p_lat,p_lng,coalesce(p_text,''),a.id,now())
 ON CONFLICT(id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,text=excluded.text,created_by=a.id,updated_at=now()
 WHERE m.data_file=a.data_file RETURNING m.id INTO result;
 IF result IS NULL THEN RAISE EXCEPTION 'Forbidden marker' USING ERRCODE='42501'; END IF;
 RETURN result;
END $$;
CREATE FUNCTION public.amimaper_marker_delete(p_file text,p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users;
BEGIN
 IF p_file IS NULL THEN RAISE EXCEPTION 'Invalid file'; END IF;
 a:=amimaper_private.work_actor(p_file);
 DELETE FROM public.custom_markers m WHERE m.id=p_id AND m.data_file=a.data_file;
END $$;
CREATE FUNCTION public.amimaper_admin_locations()
RETURNS TABLE(user_id text,data_file text,address text,lat double precision,lng double precision,status text,updated_at timestamptz,worker_type text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users;
BEGIN
 a:=amimaper_private.work_actor();
 -- Explicit admin only pending review of legacy can_view_others fallback.
 IF a.worker_type IS DISTINCT FROM '관리자' THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT v.user_id,v.data_file,v.address,v.lat,v.lng,v.status,v.updated_at,u.worker_type
 FROM public.user_last_locations v JOIN public.users u ON u.id=v.user_id
 WHERE nullif(btrim(u.worker_type),'') IS NOT NULL AND upper(btrim(u.worker_type))<>'NULL' AND u.worker_type<>'관리자'
 ORDER BY v.updated_at DESC LIMIT 5000;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_save_status(text,jsonb,text,boolean),public.amimaper_marker_write(text,uuid,double precision,double precision,text),public.amimaper_marker_delete(text,uuid),public.amimaper_admin_locations() FROM PUBLIC,anon,authenticated;
-- No grants yet. Revoke direct table writes at coordinated cutover, otherwise
-- RPC restrictions can be bypassed. Validate session revocation and role rules.
ROLLBACK;
