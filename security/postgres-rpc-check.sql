\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE SCHEMA amimaper_private;
CREATE TABLE public.users(id text PRIMARY KEY, data_file text, worker_type text);
CREATE TABLE amimaper_private.auth_links(auth_user_id uuid PRIMARY KEY,legacy_user_id text);
CREATE TABLE public.meters(data_file text,meter_id text,address text,status text,user_id text,lat double precision,lng double precision,updated_at timestamptz, UNIQUE(data_file,meter_id,address));
CREATE TABLE public.custom_markers(id uuid PRIMARY KEY,data_file text,lat double precision,lng double precision,text text,created_by text,updated_at timestamptz);
CREATE VIEW public.user_last_locations AS SELECT user_id,data_file,address,lat,lng,status,updated_at FROM public.meters;
INSERT INTO public.users VALUES ('meter','a.xlsx','계기작업자'),('modem','a.xlsx','모뎀작업자'),('other','b.xlsx','모뎀작업자'),('admin','a.xlsx','관리자'),('activation','a.xlsx','개통');
INSERT INTO amimaper_private.auth_links SELECT ('00000000-0000-0000-0000-00000000000'||n)::uuid,id FROM (VALUES(1,'meter'),(2,'modem'),(3,'other'),(4,'admin'),(5,'activation')) v(n,id);
-- Candidate is loaded by the CI shell into this disposable database only.
