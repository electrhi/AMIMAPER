-- REVIEW ONLY: isolated SQL candidate. No production grants.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
  RAISE EXCEPTION 'Isolated fixture approval required';
 END IF;
END $$;
CREATE TABLE amimaper_private.assignment_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id text NOT NULL, actor_auth_id uuid NOT NULL, target_id text NOT NULL,
 old_file text, new_file text NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE amimaper_private.assignment_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.assignment_audit FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.amimaper_admin_assign_file(p_target text,p_expected text,p_file text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; target public.users; next_file text;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
  RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501';
 END IF;
 IF p_target IS NULL OR btrim(p_target)='' OR p_file IS NULL THEN RAISE EXCEPTION 'Invalid assignment'; END IF;
 SELECT u.* INTO target FROM public.users u WHERE u.id=p_target FOR UPDATE;
 IF NOT FOUND OR target.worker_type IS NULL OR target.worker_type NOT IN ('계기작업자','모뎀작업자','개통')
 OR (target.worker_type='개통' AND target.can_view_others IS TRUE) THEN
  RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501';
 END IF;
 IF target.data_file IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Assignment changed' USING ERRCODE='40001'; END IF;
 next_file:=btrim(p_file);
 IF upper(next_file)='EMPTY' THEN next_file:=''; END IF;
 IF next_file<>'' THEN
  IF next_file !~* '^[^/\\]+[.]xlsx?$' OR next_file LIKE 'geoCache_%' THEN RAISE EXCEPTION 'Invalid workbook'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(next_file,0));
  IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='excels' AND name=next_file)
     OR NOT EXISTS(SELECT 1 FROM amimaper_private.meter_inventory WHERE data_file=next_file) THEN
   RAISE EXCEPTION 'Workbook not ready' USING ERRCODE='42501';
  END IF;
 END IF;
 IF target.data_file IS NOT DISTINCT FROM next_file THEN RETURN next_file; END IF;
 UPDATE public.users SET data_file=next_file WHERE id=p_target;
 INSERT INTO amimaper_private.assignment_audit(actor_id,actor_auth_id,target_id,old_file,new_file)
 VALUES(a.id,auth.uid(),target.id,target.data_file,next_file);
 RETURN next_file;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_admin_assign_file(text,text,text) FROM PUBLIC,anon,authenticated,service_role;
-- Grant to authenticated only after approved coordinated cutover; CI grants in fixture only.
ROLLBACK;
