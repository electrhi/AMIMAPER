-- REVIEW ONLY: durable non-secret handoff journal in isolated stack.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.credential_handoff_journal(
 operation_id uuid PRIMARY KEY, auth_user_id uuid NOT NULL,target_id text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('admin_bootstrap','admin_enrollment')),
 state text NOT NULL DEFAULT 'issued' CHECK(state IN ('issued','consumed','cancelled','expired')),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,
 issued_by name NOT NULL DEFAULT current_user,ended_at timestamptz,ended_by name,
 CHECK((state='issued' AND ended_at IS NULL AND ended_by IS NULL) OR (state<>'issued' AND ended_at IS NOT NULL AND ended_by IS NOT NULL))
);
ALTER TABLE amimaper_private.credential_handoff_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.credential_handoff_journal FROM PUBLIC,anon,authenticated,service_role,authenticator;
-- Check the exact reserved identity and approved operation, not merely a
-- caller-supplied role. Bootstrap is an intentional unlinked initial account.
CREATE FUNCTION amimaper_private.admin_handoff_identity(p_operation uuid,p_auth uuid,p_target text,p_purpose text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE v_alias text;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM 1 FROM public.users WHERE id=p_target AND worker_type='관리자' AND lower(coalesce(btrim(data_file),'')) IN ('','empty') FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM amimaper_private.auth_links WHERE legacy_user_id=p_target OR auth_user_id=p_auth) THEN RETURN false; END IF;
 IF p_purpose='admin_bootstrap' THEN
  SELECT alias INTO v_alias FROM amimaper_private.auth_admin_bootstrap WHERE operation_id=p_operation AND target_id=p_target AND state='pending' FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id WHERE u.worker_type='관리자') THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM auth.users WHERE id=p_auth AND email=v_alias AND email_confirmed_at IS NOT NULL AND raw_app_meta_data->>'amimaper_admin_bootstrap_operation'=p_operation::text);
 ELSIF p_purpose='admin_enrollment' THEN
  SELECT j.alias INTO v_alias FROM amimaper_private.auth_admin_enrollment j
  JOIN public.users u ON u.id=j.approver_id AND u.worker_type='관리자'
  JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id AND l.auth_user_id=j.approver_auth_id
  JOIN auth.sessions s ON s.id=j.approver_session_id AND s.user_id=l.auth_user_id
  WHERE j.operation_id=p_operation AND j.target_id=p_target AND j.state='approved' AND j.expires_at>clock_timestamp()
  AND j.approver_auth_id<>p_auth AND EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=s.user_id AND f.status='verified')
  AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs x WHERE x.target_auth_id=s.user_id AND (x.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=x.completed_at))
  AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs x WHERE x.auth_user_id=s.user_id AND (x.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=x.completed_at))
  FOR SHARE OF j,u,l,s;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM auth.users WHERE id=p_auth AND email=v_alias AND email_confirmed_at IS NOT NULL AND raw_app_meta_data->>'amimaper_admin_enrollment_operation'=p_operation::text);
 END IF;
 RETURN false;
END $body$;
CREATE FUNCTION amimaper_private.record_admin_handoff(p_operation uuid,p_auth uuid,p_target text,p_purpose text,p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_auth IS NULL OR p_target IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 1 AND 600000 THEN RAISE EXCEPTION 'Invalid handoff' USING ERRCODE='22023'; END IF;
 IF NOT amimaper_private.admin_handoff_identity(p_operation,p_auth,p_target,p_purpose) THEN RAISE EXCEPTION 'Handoff identity unavailable' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.credential_handoff_journal(operation_id,auth_user_id,target_id,purpose,expires_at)
 VALUES(p_operation,p_auth,p_target,p_purpose,clock_timestamp()+p_ttl_ms*interval '1 millisecond');
 RETURN true;
END $body$;
CREATE FUNCTION amimaper_private.consume_admin_handoff(p_operation uuid,p_auth uuid,p_target text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.credential_handoff_journal;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_operation;
 IF NOT FOUND OR j.state<>'issued' OR j.auth_user_id IS DISTINCT FROM p_auth OR j.target_id IS DISTINCT FROM p_target OR j.expires_at<=clock_timestamp()
 THEN RETURN false; END IF;
 IF NOT amimaper_private.admin_handoff_identity(p_operation,p_auth,p_target,j.purpose) THEN RETURN false; END IF;
 UPDATE amimaper_private.credential_handoff_journal SET state='consumed',ended_at=clock_timestamp(),ended_by=current_user
 WHERE operation_id=p_operation AND state='issued' AND expires_at>clock_timestamp();
 RETURN FOUND;
END $body$;
CREATE FUNCTION amimaper_private.retire_admin_handoff(p_operation uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 UPDATE amimaper_private.credential_handoff_journal
 SET state=CASE WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'cancelled' END,ended_at=clock_timestamp(),ended_by=current_user
 WHERE operation_id=p_operation AND state='issued';
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.admin_handoff_identity(uuid,uuid,text,text),amimaper_private.record_admin_handoff(uuid,uuid,text,text,integer),amimaper_private.consume_admin_handoff(uuid,uuid,text),amimaper_private.retire_admin_handoff(uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
ROLLBACK;
