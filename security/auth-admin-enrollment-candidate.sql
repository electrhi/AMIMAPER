-- REVIEW ONLY: additional administrators, isolated local stack.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.auth_admin_enrollment(
 operation_id uuid PRIMARY KEY,target_id text NOT NULL,alias text NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','approved','linked','invalidated')),
 approver_id text,approver_auth_id uuid,approver_session_id uuid,
 auth_user_id uuid UNIQUE,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes'),finished_at timestamptz
);
ALTER TABLE amimaper_private.auth_admin_enrollment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.auth_admin_enrollment FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE UNIQUE INDEX auth_admin_enrollment_pending ON amimaper_private.auth_admin_enrollment(target_id) WHERE state IN ('reserved','approved');
CREATE FUNCTION amimaper_private.reserve_admin_enrollment(p_target text,p_operation uuid) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.users; v_alias text;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,1);
 IF p_operation IS NULL OR p_target IS NULL OR p_target<>btrim(p_target) OR octet_length(p_target) NOT BETWEEN 1 AND 64 OR p_target ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid target' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.users WHERE id=p_target FOR UPDATE;
 IF NOT FOUND OR t.worker_type IS DISTINCT FROM '관리자' OR lower(coalesce(btrim(t.data_file),'')) NOT IN ('','empty') THEN RAISE EXCEPTION 'Unsupported administrator' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id WHERE u.worker_type='관리자') OR
 EXISTS(SELECT 1 FROM amimaper_private.auth_links WHERE legacy_user_id=p_target) THEN RAISE EXCEPTION 'Enrollment unavailable' USING ERRCODE='55000'; END IF;
 v_alias:=encode(sha256(convert_to(p_target,'UTF8')),'hex')||'@amimaper.example.com';
 INSERT INTO amimaper_private.auth_admin_enrollment(operation_id,target_id,alias) VALUES(p_operation,p_target,v_alias);
 RETURN v_alias;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_admin_enrollment(text,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION amimaper_private.invalidate_admin_enrollment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  UPDATE amimaper_private.auth_admin_enrollment SET state='invalidated',finished_at=clock_timestamp() WHERE (target_id=OLD.id OR approver_id=OLD.id) AND state IN ('reserved','approved');
  RETURN OLD;
 END IF;
 IF OLD.id IS DISTINCT FROM NEW.id OR OLD.worker_type IS DISTINCT FROM NEW.worker_type OR OLD.data_file IS DISTINCT FROM NEW.data_file THEN
  UPDATE amimaper_private.auth_admin_enrollment SET state='invalidated',finished_at=clock_timestamp() WHERE (target_id=OLD.id OR approver_id=OLD.id) AND state IN ('reserved','approved');
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.invalidate_admin_enrollment() FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE TRIGGER amimaper_invalidate_admin_enrollment BEFORE DELETE OR UPDATE OF id,worker_type,data_file ON public.users
FOR EACH ROW EXECUTE FUNCTION amimaper_private.invalidate_admin_enrollment();
CREATE FUNCTION public.amimaper_approve_admin_enrollment(p_operation uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.auth_admin_enrollment; t public.users;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,1);
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.auth_admin_enrollment WHERE operation_id=p_operation AND state='reserved';
 IF NOT FOUND OR j.target_id=a.id THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.users WHERE id=j.target_id FOR UPDATE;
 IF NOT FOUND OR t.worker_type IS DISTINCT FROM '관리자' OR lower(coalesce(btrim(t.data_file),'')) NOT IN ('','empty') THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 UPDATE amimaper_private.auth_admin_enrollment SET state='approved',approver_id=a.id,approver_auth_id=auth.uid(),approver_session_id=(auth.jwt()->>'session_id')::uuid
 WHERE operation_id=p_operation AND state='reserved' AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'Enrollment unavailable' USING ERRCODE='42501'; END IF;
 RETURN true;
END $$;
CREATE FUNCTION public.amimaper_confirm_admin_enrollment(p_operation uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.auth_admin_enrollment; t public.users; v_auth uuid:=auth.uid(); v_sid uuid;
BEGIN
 PERFORM amimaper_private.provision_acl();
 IF v_auth IS NULL OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' OR NOT amimaper_private.active_auth_session() THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 v_sid:=(auth.jwt()->>'session_id')::uuid;
 PERFORM pg_advisory_xact_lock(671032,1);
 PERFORM 1 FROM auth.sessions WHERE id=v_sid AND user_id=v_auth FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.auth_admin_enrollment WHERE operation_id=p_operation AND state='approved';
 IF NOT FOUND OR j.approver_auth_id=v_auth THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 JOIN auth.sessions s ON s.user_id=l.auth_user_id
 WHERE u.id=j.approver_id AND u.worker_type='관리자' AND l.auth_user_id=j.approver_auth_id AND s.id=j.approver_session_id
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=s.user_id AND (r.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=r.completed_at))
 FOR SHARE OF u,l,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approver changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.users WHERE id=j.target_id FOR UPDATE;
 IF NOT FOUND OR t.worker_type IS DISTINCT FROM '관리자' OR lower(coalesce(btrim(t.data_file),'')) NOT IN ('','empty') THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.auth_admin_enrollment WHERE operation_id=p_operation FOR UPDATE;
 IF j.state<>'approved' OR j.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Enrollment unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.users a WHERE a.id=v_auth AND a.email=j.alias AND a.email_confirmed_at IS NOT NULL
 AND a.raw_app_meta_data->>'amimaper_admin_enrollment_operation'=p_operation::text AND a.created_at>=j.created_at FOR SHARE;
 IF NOT FOUND OR NOT amimaper_private.active_auth_session() THEN RAISE EXCEPTION 'Enrollment denied' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.auth_links(auth_user_id,legacy_user_id) VALUES(v_auth,j.target_id);
 UPDATE amimaper_private.auth_admin_enrollment SET state='linked',auth_user_id=v_auth,finished_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_approve_admin_enrollment(uuid),public.amimaper_confirm_admin_enrollment(uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_approve_admin_enrollment(uuid),public.amimaper_confirm_admin_enrollment(uuid) TO authenticated;
ROLLBACK;
