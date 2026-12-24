-- REVIEW ONLY. Install after session-guard-candidate.sql in the isolated fixture.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.password_reset_jobs (
 operation_id uuid PRIMARY KEY, actor_auth_id uuid NOT NULL, actor_id text NOT NULL,
 target_auth_id uuid NOT NULL, target_id text NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz
);
ALTER TABLE amimaper_private.password_reset_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.password_reset_jobs FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX password_reset_one_pending ON amimaper_private.password_reset_jobs(target_auth_id) WHERE completed_at IS NULL;
CREATE INDEX password_reset_target_time ON amimaper_private.password_reset_jobs(target_auth_id,completed_at);
-- Keep the session itself intact. The app denies pending resets and sessions
-- created on or before completion, even if Auth has not removed them yet.
CREATE OR REPLACE FUNCTION amimaper_private.active_auth_session() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
  SELECT 1 FROM auth.sessions s
  WHERE s.id=CASE WHEN (auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (auth.jwt()->>'session_id')::uuid ELSE NULL END
    AND s.user_id=auth.uid()
    AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j
      WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 )
$$;
REVOKE ALL ON FUNCTION amimaper_private.active_auth_session() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION amimaper_private.work_actor(p_file text DEFAULT NULL)
RETURNS public.users LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; sid uuid;
BEGIN
 IF NOT amimaper_private.active_auth_session() THEN RAISE EXCEPTION 'Session revoked' USING ERRCODE='42501'; END IF;
 sid:=(auth.jwt()->>'session_id')::uuid;
 -- Hold the session row while the privileged transaction runs.
 PERFORM 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=auth.uid() FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Session revoked' USING ERRCODE='42501'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l
 ON l.legacy_user_id=u.id WHERE l.auth_user_id=auth.uid() FOR SHARE OF u,l;
 IF NOT FOUND OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 -- Recheck after locking the user/link: a reset may have started while waiting.
 IF NOT amimaper_private.active_auth_session() THEN RAISE EXCEPTION 'Session revoked or reset pending' USING ERRCODE='42501'; END IF;
 IF p_file IS NOT NULL AND (a.data_file IS DISTINCT FROM p_file OR btrim(p_file)='' OR lower(btrim(p_file)) IN ('empty','null','none','-')) THEN RAISE EXCEPTION 'Assignment changed' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;

REVOKE ALL ON FUNCTION amimaper_private.work_actor(text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.amimaper_begin_password_reset(p_target text,p_operation uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; target_auth uuid;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
  RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501';
 END IF;
 IF p_operation IS NULL OR p_target IS NULL OR p_target=a.id THEN RAISE EXCEPTION 'Invalid target' USING ERRCODE='22023'; END IF;
 SELECT l.auth_user_id INTO target_auth FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE u.id=p_target AND u.worker_type IN ('계기작업자','모뎀작업자','개통')
 AND NOT (u.worker_type='개통' AND u.can_view_others IS TRUE) FOR UPDATE OF u,l;
 IF NOT FOUND OR target_auth=auth.uid() THEN RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs WHERE target_auth_id=target_auth AND completed_at IS NULL) THEN
  RAISE EXCEPTION 'Password reset pending review' USING ERRCODE='55000';
 END IF;
 INSERT INTO amimaper_private.password_reset_jobs(operation_id,actor_auth_id,actor_id,target_auth_id,target_id)
 VALUES(p_operation,auth.uid(),a.id,target_auth,p_target);
 RETURN target_auth;
END $$;
CREATE FUNCTION public.amimaper_finish_password_reset(p_operation uuid,p_auth_user uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.password_reset_jobs;
BEGIN
 SELECT * INTO j FROM amimaper_private.password_reset_jobs WHERE operation_id=p_operation AND target_auth_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.completed_at IS NOT NULL THEN RAISE EXCEPTION 'No pending reset' USING ERRCODE='55000'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE u.id=j.target_id AND l.auth_user_id=j.target_auth_id AND u.worker_type IN ('계기작업자','모뎀작업자','개통')
 AND NOT (u.worker_type='개통' AND u.can_view_others IS TRUE) FOR SHARE OF u,l;
 IF NOT FOUND THEN RAISE EXCEPTION 'Target identity changed' USING ERRCODE='42501'; END IF;
 UPDATE amimaper_private.password_reset_jobs SET completed_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_password_reset(text,uuid),public.amimaper_finish_password_reset(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Only CI grants execution. Finish must remain trusted server-only.
-- No passwords, token strings or credential hashes are stored here.
ROLLBACK;
