\set ON_ERROR_STOP on
ALTER TABLE public.users ADD COLUMN can_view_others boolean, ADD COLUMN "Group" bigint, ADD COLUMN category smallint, ADD COLUMN info text, ADD COLUMN password text;
CREATE TABLE public.excel_files(id uuid);
CREATE VIEW public.user_last_locations_latest AS SELECT * FROM public.user_last_locations;
CREATE SCHEMA storage;
CREATE TABLE storage.objects(bucket_id text,name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated;
CREATE POLICY fixture_old_open ON storage.objects FOR ALL TO anon,authenticated USING(true) WITH CHECK(true);
INSERT INTO storage.objects VALUES ('excels','a.xlsx'),('excels','b.xlsx'),('excels','geoCache_a.xlsx.json'),('other','public.txt');
