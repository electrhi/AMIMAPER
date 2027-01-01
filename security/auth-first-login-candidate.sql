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
 operation_id uuid UNIQUE, started_at timestamptz, completed_at timestamptz, reissued_at timestamptz
);
ALTER TABLE amimaper_private.first_login_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.first_login_jobs FROM PUBLIC,anon,authenticated,service_role,authenticator;
-- A failed cross-system password update remains pending until explicit
-- owner recovery. No passwords, hashes or tokens in the audit record.
CREATE TABLE amimaper_private.first_login_recoveries(
 operation_id uuid PRIMARY KEY, previous_operation uuid NOT NULL UNIQUE,
 auth_user_id uuid NOT NULL, target_id text NOT NULL, worker_type text NOT NULL,
 requested_by name NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz
);
ALTER TABLE amimaper_private.first_login_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.first_login_recoveries FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE UNIQUE INDEX first_login_one_recovery ON amimaper_private.first_login_recoveries(auth_user_id) WHERE finished_at IS NULL;
-- Ordinary reset must not race the initial-password workflow.
CREATE FUNCTION amimaper_private.deny_reset_during_first_login() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs WHERE auth_user_id=NEW.target_auth_id AND completed_at IS NULL)
 THEN RAISE EXCEPTION 'Initial credential change pending' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.deny_reset_during_first_login() FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE TRIGGER amimaper_deny_reset_during_first_login BEFORE INSERT ON amimaper_private.password_reset_jobs
FOR EACH ROW EXECUTE FUNCTION amimaper_private.deny_reset_during_first_login();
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
 OR (a.worker_type='관리자' AND ((auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' OR NOT EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=v_auth AND f.status='verified')))
 OR (a.worker_type='개통' AND a.can_view_others IS TRUE) THEN RAISE EXCEPTION 'First login denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=v_auth FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS NOT NULL OR j.completed_at IS NOT NULL THEN RAISE EXCEPTION 'First login unavailable' USING ERRCODE='55000'; END IF;
 IF j.reissued_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=v_sid AND s.user_id=v_auth AND s.created_at>j.reissued_at)
 THEN RAISE EXCEPTION 'Fresh session required' USING ERRCODE='42501'; END IF;
 IF a.worker_type='관리자' AND j.reissued_at IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM amimaper_private.first_login_recoveries r JOIN amimaper_private.admin_first_login_recovery_approvals ap ON ap.operation_id=r.operation_id
 JOIN auth.mfa_factors f ON f.id=ap.factor_id AND f.user_id=v_auth AND f.status='verified' AND f.factor_type='totp'
 WHERE r.auth_user_id=v_auth AND r.finished_at=j.reissued_at
 ) AND NOT EXISTS(
 SELECT 1 FROM amimaper_private.first_login_recoveries r JOIN amimaper_private.admin_first_login_recovery_approvals ap ON ap.operation_id=r.operation_id
 JOIN auth.mfa_factors f ON f.id=ap.factor_id AND f.user_id=v_auth AND f.status='verified' AND f.factor_type='totp'
 WHERE r.auth_user_id=v_auth AND r.finished_at IS NOT NULL AND r.finished_at=(SELECT max(x.finished_at) FROM amimaper_private.first_login_recoveries x WHERE x.auth_user_id=v_auth)
 ) AND NOT EXISTS(
 SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r JOIN auth.mfa_factors f ON f.id=r.new_factor AND f.user_id=v_auth AND f.status='verified' AND f.factor_type='totp'
 WHERE r.target_auth_id=v_auth AND r.state='rearmed' AND r.rearmed_at=j.reissued_at
 ) THEN RAISE EXCEPTION 'Retained MFA factor required' USING ERRCODE='42501'; END IF;
 IF a.worker_type='관리자' AND EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.target_auth_id=v_auth AND r.state='rearmed' AND r.rearmed_at=j.reissued_at)
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r JOIN auth.mfa_factors f ON f.id=r.new_factor AND f.user_id=v_auth AND f.status='verified' AND f.factor_type='totp' WHERE r.target_auth_id=v_auth AND r.state='rearmed' AND r.rearmed_at=j.reissued_at)
 THEN RAISE EXCEPTION 'Replacement MFA factor required' USING ERRCODE='42501'; END IF;
 IF a.worker_type='관리자' AND j.reissued_at IS NOT NULL AND (SELECT count(*) FROM auth.mfa_factors WHERE user_id=v_auth AND status='verified')<>1 THEN RAISE EXCEPTION 'Retained MFA factor required' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=p_operation OR r.previous_operation=p_operation)
 OR EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.operation_id=p_operation OR r.previous_operation=p_operation)
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=p_operation)
 THEN RAISE EXCEPTION 'Retired operation' USING ERRCODE='55000'; END IF;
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
 WHERE auth_user_id=p_auth_user AND operation_id=p_operation AND completed_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=p_operation)
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.operation_id=p_operation)
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=p_operation);
 IF NOT FOUND THEN RAISE EXCEPTION 'First login unavailable' USING ERRCODE='55000'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_first_login_change(uuid),public.amimaper_finish_first_login_change(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_begin_first_login_change(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_finish_first_login_change(uuid,uuid) TO service_role;
-- Owner-only worker recovery. The caller must have independently confirmed
-- the worker identity, stopped/drained all previous password-update requests
-- and prevented concurrent out-of-band Auth writes. This flag is an operator
-- attestation, not a technical proof of quiescence.
CREATE FUNCTION amimaper_private.reserve_first_login_recovery(p_auth_user uuid,p_previous uuid,p_recovery uuid,p_drained boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.first_login_jobs;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' OR p_drained IS DISTINCT FROM true THEN RAISE EXCEPTION 'Reviewed drained recovery required' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 IF p_auth_user IS NULL OR p_previous IS NULL OR p_recovery IS NULL OR p_previous=p_recovery THEN RAISE EXCEPTION 'Invalid recovery' USING ERRCODE='22023'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS NULL OR a.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (a.worker_type='개통' AND a.can_view_others IS TRUE)
 THEN RAISE EXCEPTION 'Worker recovery only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS DISTINCT FROM p_previous OR j.completed_at IS NOT NULL OR j.started_at IS NULL
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE (r.auth_user_id=p_auth_user AND r.finished_at IS NULL) OR r.operation_id IN (p_previous,p_recovery) OR r.previous_operation=p_recovery)
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id IN (p_previous,p_recovery) OR (r.auth_user_id=p_auth_user AND r.finished_at IS NULL))
 OR EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=p_auth_user AND r.completed_at IS NULL)
 THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 INSERT INTO amimaper_private.first_login_recoveries(operation_id,previous_operation,auth_user_id,target_id,worker_type,requested_by)
 VALUES(p_recovery,p_previous,p_auth_user,a.id,a.worker_type,current_user);
 UPDATE amimaper_private.first_login_jobs SET operation_id=p_recovery,started_at=clock_timestamp() WHERE auth_user_id=p_auth_user;
 RETURN true;
END $$;
CREATE FUNCTION amimaper_private.finish_first_login_recovery(p_auth_user uuid,p_recovery uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; r amimaper_private.first_login_recoveries; j amimaper_private.first_login_jobs;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS NULL OR a.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (a.worker_type='개통' AND a.can_view_others IS TRUE)
 THEN RAISE EXCEPTION 'Worker recovery only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS DISTINCT FROM p_recovery OR j.completed_at IS NOT NULL
 THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 SELECT * INTO r FROM amimaper_private.first_login_recoveries WHERE operation_id=p_recovery AND auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR r.finished_at IS NOT NULL OR r.target_id IS DISTINCT FROM a.id OR r.worker_type IS DISTINCT FROM a.worker_type
 THEN RAISE EXCEPTION 'Recovery identity changed' USING ERRCODE='42501'; END IF;
 -- Trusted Auth Admin API must update the fresh temporary password and
 -- server-controlled marker together; no direct auth.users credential writes.
 PERFORM 1 FROM auth.users WHERE id=p_auth_user AND raw_app_meta_data->>'amimaper_first_login_recovery'=p_recovery::text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credential reissue not confirmed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.first_login_jobs SET operation_id=NULL,started_at=NULL,reissued_at=clock_timestamp() WHERE auth_user_id=p_auth_user;
 UPDATE amimaper_private.first_login_recoveries SET finished_at=clock_timestamp() WHERE operation_id=p_recovery;
 -- Still NOT completed: the new temporary password must be changed via
 -- the original first-login flow, in a fresh session.
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_first_login_recovery(uuid,uuid,uuid,boolean),amimaper_private.finish_first_login_recovery(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
-- Retained-factor administrator recovery requires independent MFA approval.
CREATE TABLE amimaper_private.admin_first_login_recovery_approvals(
 operation_id uuid PRIMARY KEY, previous_operation uuid NOT NULL,
 target_auth_id uuid NOT NULL, target_id text NOT NULL, factor_id uuid NOT NULL,
 approver_auth_id uuid NOT NULL, approver_id text NOT NULL, approver_session_id uuid NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes')
);
ALTER TABLE amimaper_private.admin_first_login_recovery_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.admin_first_login_recovery_approvals FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION public.amimaper_approve_admin_first_login_recovery(p_target uuid,p_previous uuid,p_operation uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; t public.users; j amimaper_private.first_login_jobs; f uuid;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2'
 OR p_target IS NULL OR p_target=auth.uid() OR p_previous IS NULL OR p_operation IS NULL OR p_previous=p_operation
 THEN RAISE EXCEPTION 'Independent administrator MFA approval required' USING ERRCODE='42501'; END IF;
 SELECT u.* INTO t FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_target FOR SHARE OF u,l;
 IF NOT FOUND OR t.worker_type IS DISTINCT FROM '관리자' THEN RAISE EXCEPTION 'Administrator recovery only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_target FOR SHARE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM t.id OR j.operation_id IS DISTINCT FROM p_previous OR j.completed_at IS NOT NULL
 THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 SELECT id INTO f FROM auth.mfa_factors WHERE user_id=p_target AND status='verified' AND factor_type='totp' ORDER BY id LIMIT 1 FOR SHARE;
 IF NOT FOUND OR (SELECT count(*) FROM auth.mfa_factors WHERE user_id=p_target AND status='verified')<>1
 THEN RAISE EXCEPTION 'Exactly one retained verified TOTP required' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.admin_first_login_recovery_approvals(operation_id,previous_operation,target_auth_id,target_id,factor_id,approver_auth_id,approver_id,approver_session_id)
 VALUES(p_operation,p_previous,p_target,t.id,f,auth.uid(),a.id,(auth.jwt()->>'session_id')::uuid);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_approve_admin_first_login_recovery(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_approve_admin_first_login_recovery(uuid,uuid,uuid) TO authenticated;
CREATE FUNCTION amimaper_private.assert_admin_first_login_recovery(p_target uuid,p_target_id text,p_previous uuid,p_operation uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.admin_first_login_recovery_approvals;
BEGIN
 SELECT * INTO r FROM amimaper_private.admin_first_login_recovery_approvals WHERE operation_id=p_operation FOR SHARE;
 IF NOT FOUND OR r.target_auth_id IS DISTINCT FROM p_target OR r.target_id IS DISTINCT FROM p_target_id
 OR r.previous_operation IS DISTINCT FROM p_previous OR r.expires_at<=clock_timestamp() OR r.approver_auth_id=p_target
 THEN RAISE EXCEPTION 'Independent approval unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 JOIN auth.sessions s ON s.user_id=l.auth_user_id
 WHERE u.id=r.approver_id AND u.worker_type='관리자' AND l.auth_user_id=r.approver_auth_id AND s.id=r.approver_session_id
 AND EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=s.user_id AND f.status='verified')
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 FOR SHARE OF u,l,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approver changed' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.mfa_factors WHERE id=r.factor_id AND user_id=p_target AND status='verified' AND factor_type='totp' FOR SHARE;
 IF NOT FOUND OR (SELECT count(*) FROM auth.mfa_factors WHERE user_id=p_target AND status='verified')<>1
 THEN RAISE EXCEPTION 'Retained MFA factor changed' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.assert_admin_first_login_recovery(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION amimaper_private.reserve_admin_first_login_recovery(p_auth_user uuid,p_previous uuid,p_recovery uuid,p_drained boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.first_login_jobs;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' OR p_drained IS DISTINCT FROM true THEN RAISE EXCEPTION 'Reviewed drained recovery required' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 IF p_auth_user IS NULL OR p_previous IS NULL OR p_recovery IS NULL OR p_previous=p_recovery THEN RAISE EXCEPTION 'Invalid recovery' USING ERRCODE='22023'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS DISTINCT FROM '관리자' THEN RAISE EXCEPTION 'Administrator recovery only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS DISTINCT FROM p_previous OR j.completed_at IS NOT NULL OR j.started_at IS NULL
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE (r.auth_user_id=p_auth_user AND r.finished_at IS NULL) OR r.operation_id IN (p_previous,p_recovery) OR r.previous_operation=p_recovery)
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id IN (p_previous,p_recovery) OR (r.auth_user_id=p_auth_user AND r.finished_at IS NULL))
 OR EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=p_auth_user AND r.completed_at IS NULL)
 THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.assert_admin_first_login_recovery(p_auth_user,a.id,p_previous,p_recovery);
 INSERT INTO amimaper_private.first_login_recoveries(operation_id,previous_operation,auth_user_id,target_id,worker_type,requested_by)
 VALUES(p_recovery,p_previous,p_auth_user,a.id,a.worker_type,current_user);
 UPDATE amimaper_private.first_login_jobs SET operation_id=p_recovery,started_at=clock_timestamp() WHERE auth_user_id=p_auth_user;
 RETURN true;
END $$;
CREATE FUNCTION amimaper_private.finish_admin_first_login_recovery(p_auth_user uuid,p_recovery uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; r amimaper_private.first_login_recoveries; j amimaper_private.first_login_jobs;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS DISTINCT FROM '관리자' THEN RAISE EXCEPTION 'Administrator recovery only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.operation_id IS DISTINCT FROM p_recovery OR j.completed_at IS NOT NULL
 THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 SELECT * INTO r FROM amimaper_private.first_login_recoveries WHERE operation_id=p_recovery AND auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR r.finished_at IS NOT NULL OR r.target_id IS DISTINCT FROM a.id OR r.worker_type IS DISTINCT FROM a.worker_type
 THEN RAISE EXCEPTION 'Recovery identity changed' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.assert_admin_first_login_recovery(p_auth_user,a.id,r.previous_operation,p_recovery);
 -- Trusted Auth Admin API must update the fresh temporary password and
 -- server-controlled marker together; no direct auth.users credential writes.
 PERFORM 1 FROM auth.users WHERE id=p_auth_user AND raw_app_meta_data->>'amimaper_first_login_recovery'=p_recovery::text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credential reissue not confirmed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.first_login_jobs SET operation_id=NULL,started_at=NULL,reissued_at=clock_timestamp() WHERE auth_user_id=p_auth_user;
 UPDATE amimaper_private.first_login_recoveries SET finished_at=clock_timestamp() WHERE operation_id=p_recovery;
 -- Still NOT completed: the new temporary password must be changed via
 -- the original first-login flow, in a fresh session.
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_admin_first_login_recovery(uuid,uuid,uuid,boolean),amimaper_private.finish_admin_first_login_recovery(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;

-- REVIEW ONLY: a distinct lost-device protocol for already onboarded admins.
-- No factor secrets, credentials, token strings or recovery codes are stored.
CREATE TABLE amimaper_private.admin_mfa_recovery_jobs(
 operation_id uuid PRIMARY KEY, target_auth_id uuid NOT NULL,target_id text NOT NULL,
 previous_operation uuid NOT NULL, approver_auth_id uuid NOT NULL,approver_id text NOT NULL,approver_session_id uuid NOT NULL,
 old_factors uuid[],new_factor uuid,state text NOT NULL DEFAULT 'approved' CHECK(state IN ('approved','reserved','enrollment','rearmed')),
 expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes'),
 reserved_at timestamptz,enrollment_at timestamptz,rearmed_at timestamptz,requested_by name
);
ALTER TABLE amimaper_private.admin_mfa_recovery_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.admin_mfa_recovery_jobs FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE UNIQUE INDEX admin_mfa_recovery_pending ON amimaper_private.admin_mfa_recovery_jobs(target_auth_id) WHERE state IN ('reserved','enrollment');

CREATE FUNCTION public.amimaper_approve_admin_mfa_recovery(p_target uuid,p_operation uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users;t public.users;j amimaper_private.first_login_jobs;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' OR p_target IS NULL OR p_target=auth.uid() OR p_operation IS NULL
 THEN RAISE EXCEPTION 'Independent administrator MFA required' USING ERRCODE='42501'; END IF;
 SELECT u.* INTO t FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id WHERE l.auth_user_id=p_target FOR SHARE OF u,l;
 IF NOT FOUND OR t.worker_type IS DISTINCT FROM '관리자' THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_target FOR SHARE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM t.id OR j.completed_at IS NULL OR j.operation_id IS NULL OR j.operation_id=p_operation
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=p_operation OR r.previous_operation=p_operation)
 OR EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.previous_operation=p_operation)
 THEN RAISE EXCEPTION 'Completed onboarding required' USING ERRCODE='55000'; END IF;
 INSERT INTO amimaper_private.admin_mfa_recovery_jobs(operation_id,target_auth_id,target_id,previous_operation,approver_auth_id,approver_id,approver_session_id)
 VALUES(p_operation,p_target,t.id,j.operation_id,auth.uid(),a.id,(auth.jwt()->>'session_id')::uuid);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_approve_admin_mfa_recovery(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_approve_admin_mfa_recovery(uuid,uuid) TO authenticated;

-- Only the trusted DB operator executes this helper. All phase transitions
-- share the same lock ordering and revalidate identity, approval and sessions.
CREATE FUNCTION amimaper_private.admin_mfa_recovery_guard(p_operation uuid) RETURNS amimaper_private.admin_mfa_recovery_jobs
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.admin_mfa_recovery_jobs;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 SELECT * INTO r FROM amimaper_private.admin_mfa_recovery_jobs WHERE operation_id=p_operation;
 IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Approval unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 JOIN auth.sessions s ON s.user_id=l.auth_user_id
 WHERE u.id=r.approver_id AND u.worker_type='관리자' AND l.auth_user_id=r.approver_auth_id AND s.id=r.approver_session_id
 AND EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=s.user_id AND f.status='verified')
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 FOR SHARE OF u,l,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approver changed' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE u.id=r.target_id AND u.worker_type='관리자' AND l.auth_user_id=r.target_auth_id FOR UPDATE OF u,l;
 IF NOT FOUND THEN RAISE EXCEPTION 'Target changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM amimaper_private.admin_mfa_recovery_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Approval expired' USING ERRCODE='42501'; END IF;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.admin_mfa_recovery_guard(uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;

CREATE FUNCTION amimaper_private.reserve_admin_mfa_recovery(p_operation uuid,p_reviewed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.admin_mfa_recovery_jobs; f uuid[];
BEGIN
 IF p_reviewed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Identity and drain review required' USING ERRCODE='42501'; END IF;
 r:=amimaper_private.admin_mfa_recovery_guard(p_operation);
 IF r.state<>'approved' THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 SELECT coalesce(array_agg(id ORDER BY id),ARRAY[]::uuid[]) INTO f FROM auth.mfa_factors WHERE user_id=r.target_auth_id;
 UPDATE amimaper_private.first_login_jobs SET operation_id=p_operation,started_at=clock_timestamp(),completed_at=NULL
 WHERE auth_user_id=r.target_auth_id AND target_id=r.target_id AND operation_id=r.previous_operation AND completed_at IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Onboarding changed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.admin_mfa_recovery_jobs SET state='reserved',old_factors=f,reserved_at=clock_timestamp(),requested_by=current_user WHERE operation_id=p_operation;
 RETURN true;
END $$;

CREATE FUNCTION amimaper_private.prepare_admin_mfa_enrollment(p_operation uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.admin_mfa_recovery_jobs;
BEGIN
 r:=amimaper_private.admin_mfa_recovery_guard(p_operation);
 IF r.state<>'reserved' THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM auth.mfa_factors WHERE user_id=r.target_auth_id) THEN RAISE EXCEPTION 'Existing factors remain' USING ERRCODE='55000'; END IF;
 PERFORM 1 FROM auth.users WHERE id=r.target_auth_id AND raw_app_meta_data->>'amimaper_admin_mfa_recovery'=p_operation::text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credential reissue not confirmed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.admin_mfa_recovery_jobs SET state='enrollment',enrollment_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN true;
END $$;

CREATE FUNCTION amimaper_private.finish_admin_mfa_recovery(p_operation uuid,p_factor uuid,p_reviewed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r amimaper_private.admin_mfa_recovery_jobs; v_now timestamptz;
BEGIN
 IF p_reviewed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Independent factor ownership review required' USING ERRCODE='42501'; END IF;
 r:=amimaper_private.admin_mfa_recovery_guard(p_operation);
 IF r.state<>'enrollment' THEN RAISE EXCEPTION 'Recovery unavailable' USING ERRCODE='55000'; END IF;
 IF p_factor IS NULL OR p_factor=ANY(r.old_factors) OR (SELECT count(*) FROM auth.mfa_factors WHERE user_id=r.target_auth_id)<>1
 THEN RAISE EXCEPTION 'Unexpected factors' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.mfa_factors WHERE id=p_factor AND user_id=r.target_auth_id AND status='verified' AND factor_type='totp' AND created_at>r.enrollment_at FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'New verified TOTP required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.users WHERE id=r.target_auth_id AND raw_app_meta_data->>'amimaper_admin_mfa_recovery'=p_operation::text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credential reissue not confirmed' USING ERRCODE='55000'; END IF;
 v_now:=clock_timestamp();
 UPDATE amimaper_private.first_login_jobs SET operation_id=NULL,started_at=NULL,reissued_at=v_now
 WHERE auth_user_id=r.target_auth_id AND target_id=r.target_id AND operation_id=p_operation AND completed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Recovery changed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.admin_mfa_recovery_jobs SET state='rearmed',new_factor=p_factor,rearmed_at=v_now WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_admin_mfa_recovery(uuid,boolean),amimaper_private.prepare_admin_mfa_enrollment(uuid),amimaper_private.finish_admin_mfa_recovery(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role,authenticator;

-- Unclaimed/expired delivery is not an Auth password expiry. This distinct
-- owner-only protocol rotates a still-pending, not-started worker credential.
CREATE TABLE amimaper_private.first_login_reissues(
 operation_id uuid PRIMARY KEY,auth_user_id uuid NOT NULL,target_id text NOT NULL,
 worker_type text NOT NULL,previous_version timestamptz NOT NULL,
 requested_by name NOT NULL,started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,new_version timestamptz,
 UNIQUE(auth_user_id,previous_version)
);
ALTER TABLE amimaper_private.first_login_reissues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.first_login_reissues FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE UNIQUE INDEX first_login_reissue_pending ON amimaper_private.first_login_reissues(auth_user_id) WHERE finished_at IS NULL;

CREATE FUNCTION amimaper_private.reserve_unclaimed_first_login_reissue(p_auth_user uuid,p_expected_version timestamptz,p_operation uuid,p_reviewed boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $reissue$
DECLARE a public.users;j amimaper_private.first_login_jobs;
BEGIN
 -- Attestation requires independent identity check, retirement of old handoff,
 -- and drain of prior/concurrent external Auth writers. Not identity proof.
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' OR p_reviewed IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Reviewed credential reissue required' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 IF p_auth_user IS NULL OR p_expected_version IS NULL OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid reissue' USING ERRCODE='22023'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS NULL OR a.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (a.worker_type='개통' AND a.can_view_others IS TRUE)
 THEN RAISE EXCEPTION 'Worker reissue only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.completed_at IS NOT NULL OR j.operation_id IS NOT NULL OR j.started_at IS NOT NULL
 OR coalesce(j.reissued_at,j.issued_at) IS DISTINCT FROM p_expected_version
 OR NOT EXISTS(SELECT 1 FROM amimaper_private.auth_provision_jobs p WHERE p.auth_user_id=p_auth_user AND p.target_id=a.id AND p.state='linked')
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE (r.auth_user_id=p_auth_user AND r.finished_at IS NULL) OR r.operation_id=p_operation OR r.previous_operation=p_operation)
 OR EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.operation_id=p_operation OR r.previous_operation=p_operation)
 OR EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=p_operation OR (r.auth_user_id=p_auth_user AND r.finished_at IS NULL))
 OR EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=p_auth_user AND r.completed_at IS NULL)
 THEN RAISE EXCEPTION 'Reissue unavailable' USING ERRCODE='55000'; END IF;
 INSERT INTO amimaper_private.first_login_reissues(operation_id,auth_user_id,target_id,worker_type,previous_version,requested_by)
 VALUES(p_operation,p_auth_user,a.id,a.worker_type,p_expected_version,current_user);
 UPDATE amimaper_private.first_login_jobs SET operation_id=p_operation,started_at=clock_timestamp() WHERE auth_user_id=p_auth_user;
 RETURN true;
END $reissue$;
CREATE FUNCTION amimaper_private.finish_unclaimed_first_login_reissue(p_auth_user uuid,p_operation uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $reissue$
DECLARE a public.users;j amimaper_private.first_login_jobs;r amimaper_private.first_login_reissues;v_now timestamptz;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test'
 THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth_user FOR UPDATE OF u,l;
 IF NOT FOUND OR a.worker_type IS NULL OR a.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (a.worker_type='개통' AND a.can_view_others IS TRUE)
 THEN RAISE EXCEPTION 'Worker reissue only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM a.id OR j.completed_at IS NOT NULL OR j.operation_id IS DISTINCT FROM p_operation
 THEN RAISE EXCEPTION 'Reissue unavailable' USING ERRCODE='55000'; END IF;
 SELECT * INTO r FROM amimaper_private.first_login_reissues WHERE operation_id=p_operation AND auth_user_id=p_auth_user FOR UPDATE;
 IF NOT FOUND OR r.finished_at IS NOT NULL OR r.target_id IS DISTINCT FROM a.id OR r.worker_type IS DISTINCT FROM a.worker_type
 OR r.previous_version IS DISTINCT FROM coalesce(j.reissued_at,j.issued_at)
 THEN RAISE EXCEPTION 'Reissue identity changed' USING ERRCODE='42501'; END IF;
 -- Trusted server uses supported Auth Admin API to rotate password and
 -- app_metadata marker together. The marker is not proof against misuse
 -- by a compromised service key; the owner must verify the API outcome.
 PERFORM 1 FROM auth.users WHERE id=p_auth_user AND raw_app_meta_data->>'amimaper_unclaimed_first_login_reissue'=p_operation::text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credential rotation not confirmed' USING ERRCODE='55000'; END IF;
 v_now:=clock_timestamp();
 UPDATE amimaper_private.first_login_jobs SET operation_id=NULL,started_at=NULL,reissued_at=v_now WHERE auth_user_id=p_auth_user;
 UPDATE amimaper_private.first_login_reissues SET finished_at=v_now,new_version=v_now WHERE operation_id=p_operation;
 RETURN true;
END $reissue$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_unclaimed_first_login_reissue(uuid,timestamptz,uuid,boolean),amimaper_private.finish_unclaimed_first_login_reissue(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
ROLLBACK;
