-- REVIEW ONLY: initial password change gate for newly provisioned accounts.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
 -- Do not silently grandfather previously provisioned links.
 IF EXISTS(SELECT 1 FROM amimaper_private.auth_links l JOIN auth.users a ON a.id=l.auth_user_id
 WHERE a.raw_app_meta_data ?| ARRAY['amimaper_provision_operation','amimaper_admin_bootstrap_operation','amimaper_admin_enrollment_operation'])
 THEN RAISE EXCEPTION 'Existing provisioned links require reviewed transition'; END IF;
END $$;
CREATE TABLE amimaper_private.first_login_jobs(
 auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 target_id text NOT NULL, issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 operation_id uuid UNIQUE, started_at timestamptz, completed_at timestamptz
);
ALTER TABLE amimaper_private.first_login_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.first_login_jobs FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION amimaper_private.require_first_login_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM auth.users a WHERE a.id=NEW.auth_user_id AND a.raw_app_meta_data ?| ARRAY['amimaper_provision_operation','amimaper_admin_bootstrap_operation','amimaper_admin_enrollment_operation']) THEN
  INSERT INTO amimaper_private.first_login_jobs(auth_user_id,target_id) VALUES(NEW.auth_user_id,NEW.legacy_user_id)
  ON CONFLICT(auth_user_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.require_first_login_change() FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE TRIGGER amimaper_first_login_gate AFTER INSERT ON amimaper_private.auth_links
FOR EACH ROW EXECUTE FUNCTION amimaper_private.require_first_login_change();
-- Retain the previous password-reset and live-session restrictions.
CREATE OR REPLACE FUNCTION amimaper_private.active_auth_session() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
  SELECT 1 FROM auth.sessions s
  WHERE s.id=CASE WHEN (auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (auth.jwt()->>'session_id')::uuid ELSE NULL END
    AND s.user_id=auth.uid()
    AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j
      WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
    AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j
      WHERE j.auth_user_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 )
$$;
REVOKE ALL ON FUNCTION amimaper_private.active_auth_session() FROM PUBLIC,anon,authenticated;
-- A pending user cannot use work_actor(). Only this narrow self-operation
-- may use its still-live Auth session, without authorizing business access.
CREATE FUNCTION public.amimaper_begin_first_login_change(p_operation uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.first_login_jobs; v_auth uuid:=auth.uid(); v_sid uuid;
BEGIN
 PERFORM amimaper_private.provision_acl();
 IF p_operation IS NULL OR v_auth IS NULL OR (auth.jwt()->>'session_id') IS NULL THEN RAISE EXCEPTION 'First login denied' USING ERRCODE='42501'; END IF;
 v_sid:=(auth.jwt()->>'session_id')::uuid;
 PERFORM 1 FROM auth.sessions s WHERE s.id=v_sid AND s.user_id=v_auth
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=s.user_id AND (r.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=r.completed_at))
 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'First login denied' USING ERRCODE='42501'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id WHERE l.auth_user_id=v_auth FOR SHARE OF u,l;
 IF NOT FOUND OR a.worker_type IS NULL OR a.worker_type NOT IN ('관리자','계기작업자','모뎀작업자','개통')
 OR (a.worker_type='관리자' AND (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2')
 OR (a.worker_type='개통' AND a.can_view_others IS TRUE) THEN RAISE EXCEPTION 'First login denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=v_auth FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS NOT NULL OR j.completed_at IS NOT NULL THEN RAISE EXCEPTION 'First login unavailable' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.first_login_jobs SET operation_id=p_operation,started_at=clock_timestamp() WHERE auth_user_id=v_auth;
 RETURN v_auth;
END $$;
CREATE FUNCTION public.amimaper_finish_first_login_change(p_operation uuid,p_auth_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.first_login_jobs;
BEGIN
 PERFORM amimaper_private.provision_acl();
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user AND operation_id=p_operation;
 IF NOT FOUND OR j.completed_at IS NOT NULL THEN RAISE EXCEPTION 'First login unavailable' USING ERRCODE='55000'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE u.id=j.target_id AND l.auth_user_id=p_auth_user FOR SHARE OF u,l;
 IF NOT FOUND THEN RAISE EXCEPTION 'Identity changed' USING ERRCODE='42501'; END IF;
 UPDATE amimaper_private.first_login_jobs SET completed_at=clock_timestamp()
 WHERE auth_user_id=p_auth_user AND operation_id=p_operation AND completed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'First login unavailable' USING ERRCODE='55000'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_first_login_change(uuid),public.amimaper_finish_first_login_change(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_begin_first_login_change(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_finish_first_login_change(uuid,uuid) TO service_role;
ROLLBACK;
