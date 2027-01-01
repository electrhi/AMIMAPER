-- Disposable fresh local Supabase only. Do not create mock auth or storage tables.
\set ON_ERROR_STOP on
CREATE SCHEMA amimaper_private;
CREATE TABLE public.users(id text PRIMARY KEY,data_file text,worker_type text,can_view_others boolean,"Group" bigint,category smallint,info text,password text);
CREATE TABLE amimaper_private.auth_links(auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,legacy_user_id text UNIQUE);
CREATE TABLE public.meters(data_file text,meter_id text,address text,status text,user_id text,lat double precision,lng double precision,updated_at timestamptz,id serial PRIMARY KEY,owner_id text);
-- Mirror the exact pre-hotfix conflict indexes and legacy RPC contract. The
-- integration installs the existing reviewed migration verbatim before Auth/RLS.
CREATE UNIQUE INDEX meters_unique_idx ON public.meters(meter_id,address);
CREATE UNIQUE INDEX meters_unique_dataset ON public.meters(data_file,meter_id,address);
CREATE FUNCTION public.upsert_meters_admin(rows jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','pg_temp' AS $$
BEGIN
 INSERT INTO public.meters(meter_id,address,status,owner_id)
 SELECT value->>'meter_id',value->>'address',value->>'status',value->>'owner_id' FROM jsonb_array_elements(rows)
 ON CONFLICT(meter_id,address) DO UPDATE SET status=excluded.status;
END $$;
REVOKE ALL ON FUNCTION public.upsert_meters_admin(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_meters_admin(jsonb) TO service_role;
-- Enable the publication before the rest of the integration runs, rather than
-- immediately before the first subscription. Disposable local stack only.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='meters') THEN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.meters;
 END IF;
END $$;
CREATE TABLE public.custom_markers(id uuid PRIMARY KEY,data_file text,lat double precision,lng double precision,text text,created_by text,updated_at timestamptz);
CREATE TABLE public.excel_files(id uuid PRIMARY KEY,file_name text UNIQUE,original_name text,storage_path text,status text,uploaded_by text,progress_pct integer,progress_message text);
CREATE VIEW public.user_last_locations AS SELECT user_id,data_file,address,lat,lng,status,updated_at FROM public.meters;
CREATE VIEW public.user_last_locations_latest AS SELECT * FROM public.user_last_locations;
-- Supabase provides real storage.objects, auth.uid(), auth.jwt(), auth.sessions and roles.
ALTER TABLE amimaper_private.auth_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA amimaper_private FROM PUBLIC,anon,authenticated;
REVOKE ALL ON amimaper_private.auth_links FROM PUBLIC,anon,authenticated,service_role;
