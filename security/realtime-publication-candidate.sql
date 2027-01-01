-- REVIEW ONLY. A publication-wide change, allowed only for the exact reviewed
-- single-table publication. Never install on a hosted instance without approval.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
  RAISE EXCEPTION 'Isolated review only';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime'
   AND NOT puballtables AND pubinsert AND pubupdate)
 OR (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime')<>1
 OR NOT EXISTS(SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime'
   AND schemaname='public' AND tablename='meters')
 OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.meters'::regclass AND relrowsecurity)
 THEN RAISE EXCEPTION 'Publication or RLS differs from the reviewed single-table configuration';
 END IF;
END $$;
-- Existing map listens only to INSERT and UPDATE. DELETE cannot be reliably
-- authorized by row-level policies in Postgres Changes; do not publish it.
ALTER PUBLICATION supabase_realtime SET (publish = 'insert, update');
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime'
  AND pubinsert AND pubupdate AND NOT pubdelete AND NOT pubtruncate)
 THEN RAISE EXCEPTION 'Publication verification failed'; END IF;
END $$;
ROLLBACK;
