-- REVIEW ONLY: durable non-secret handoff journal in isolated stack.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.credential_handoff_journal(
 operation_id uuid PRIMARY KEY, auth_user_id uuid NOT NULL,target_id text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('admin_bootstrap','admin_enrollment','worker_provision','worker_reissue','worker_recovery','admin_first_login_recovery','admin_mfa_recovery')),
 state text NOT NULL DEFAULT 'issued' CHECK(state IN ('issued','consumed','cancelled','expired')),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,
 issued_by name NOT NULL DEFAULT current_user,ended_at timestamptz,ended_by name,
 CHECK((state='issued' AND ended_at IS NULL AND ended_by IS NULL) OR (state<>'issued' AND ended_at IS NOT NULL AND ended_by IS NOT NULL))
);
ALTER TABLE amimaper_private.credential_handoff_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.credential_handoff_journal FROM PUBLIC,anon,authenticated,service_role,authenticator;
-- Check the exact reserved identity and approved operation, not merely a
-- caller-supplied role. Bootstrap is an intentional unlinked initial account.
CREATE FUNCTION amimaper_private.admin_handoff_reserved_identity(p_operation uuid,p_auth uuid,p_target text,p_purpose text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE v_alias text;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,1);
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

-- One reviewed rotation of an unconsumed initial administrator delivery.
-- Original reservation and original journal row are never reset or reused.
CREATE TABLE amimaper_private.admin_handoff_reissues(
 operation_id uuid PRIMARY KEY,original_operation uuid NOT NULL UNIQUE,
 auth_user_id uuid NOT NULL,target_id text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('admin_bootstrap','admin_enrollment')),
 state text NOT NULL DEFAULT 'rotating' CHECK(state IN ('rotating','ready')),
 requested_by name NOT NULL DEFAULT current_user,reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ready_at timestamptz,
 CHECK((state='rotating' AND ready_at IS NULL) OR (state='ready' AND ready_at IS NOT NULL))
);
ALTER TABLE amimaper_private.admin_handoff_reissues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.admin_handoff_reissues FROM PUBLIC,anon,authenticated,service_role,authenticator;
REVOKE ALL ON FUNCTION amimaper_private.admin_handoff_reserved_identity(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;

CREATE FUNCTION amimaper_private.admin_handoff_identity(p_operation uuid,p_auth uuid,p_target text,p_purpose text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE r amimaper_private.admin_handoff_reissues;
BEGIN
 PERFORM pg_advisory_xact_lock(671032,1);
 SELECT * INTO r FROM amimaper_private.admin_handoff_reissues WHERE operation_id=p_operation;
 IF FOUND THEN
  IF r.state<>'ready' OR r.auth_user_id IS DISTINCT FROM p_auth OR r.target_id IS DISTINCT FROM p_target OR r.purpose IS DISTINCT FROM p_purpose
  OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_auth AND raw_app_meta_data->>'amimaper_admin_handoff_reissue'=p_operation::text)
  THEN RETURN false; END IF;
  RETURN amimaper_private.admin_handoff_reserved_identity(r.original_operation,p_auth,p_target,p_purpose);
 END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.admin_handoff_reissues WHERE original_operation=p_operation) THEN RETURN false; END IF;
 RETURN amimaper_private.admin_handoff_reserved_identity(p_operation,p_auth,p_target,p_purpose);
END $body$;

CREATE FUNCTION amimaper_private.reserve_admin_handoff_reissue(p_original uuid,p_auth uuid,p_operation uuid,p_reviewed boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.credential_handoff_journal;
BEGIN
 -- Attestation: independently verify identity, retire old descriptor,
 -- drain external writers; not automatic proof of recipient identity.
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' OR p_reviewed IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Reviewed rotation required' USING ERRCODE='42501'; END IF;
 IF p_original IS NULL OR p_auth IS NULL OR p_operation IS NULL OR p_operation=p_original THEN RAISE EXCEPTION 'Invalid rotation' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(671032,1);
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_original;
 IF NOT FOUND OR j.auth_user_id IS DISTINCT FROM p_auth OR NOT (j.state IN ('cancelled','expired') OR (j.state='issued' AND j.expires_at<=clock_timestamp()))
 OR EXISTS(SELECT 1 FROM amimaper_private.admin_handoff_reissues WHERE original_operation=p_original OR operation_id IN (p_original,p_operation))
 OR EXISTS(SELECT 1 FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_operation)
 THEN RAISE EXCEPTION 'Rotation unavailable' USING ERRCODE='55000'; END IF;
 IF NOT amimaper_private.admin_handoff_reserved_identity(p_original,p_auth,j.target_id,j.purpose) THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_original FOR UPDATE;
 IF NOT (j.state IN ('cancelled','expired') OR (j.state='issued' AND j.expires_at<=clock_timestamp())) THEN RAISE EXCEPTION 'Rotation unavailable' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.credential_handoff_journal SET state='expired',ended_at=clock_timestamp(),ended_by=current_user WHERE operation_id=p_original AND state='issued';
 INSERT INTO amimaper_private.admin_handoff_reissues(operation_id,original_operation,auth_user_id,target_id,purpose)
 VALUES(p_operation,p_original,p_auth,j.target_id,j.purpose);
 RETURN true;
END $body$;
CREATE FUNCTION amimaper_private.finish_admin_handoff_reissue(p_operation uuid,p_auth uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE r amimaper_private.admin_handoff_reissues;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(671032,1);
 SELECT * INTO r FROM amimaper_private.admin_handoff_reissues WHERE operation_id=p_operation AND auth_user_id=p_auth FOR UPDATE;
 IF NOT FOUND OR r.state<>'rotating' THEN RAISE EXCEPTION 'Rotation unavailable' USING ERRCODE='55000'; END IF;
 IF NOT amimaper_private.admin_handoff_reserved_identity(r.original_operation,p_auth,r.target_id,r.purpose) THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.users WHERE id=p_auth AND raw_app_meta_data->>'amimaper_admin_handoff_reissue'=p_operation::text FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM auth.mfa_factors WHERE user_id=p_auth) THEN RAISE EXCEPTION 'Rotation or factor removal unconfirmed' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.admin_handoff_reissues SET state='ready',ready_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.reserve_admin_handoff_reissue(uuid,uuid,uuid,boolean),amimaper_private.finish_admin_handoff_reissue(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;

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

-- All marked administrator reservations must have consumed audited delivery.
-- Reissue also requires a fresh session and a newly enrolled single verified
-- TOTP. Unmarked legacy integration identities remain a separate cutover gate.
CREATE FUNCTION amimaper_private.check_admin_handoff_before_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.credential_handoff_journal;r amimaper_private.admin_handoff_reissues;meta jsonb;v_op text;v_purpose text;
BEGIN
 SELECT raw_app_meta_data INTO meta FROM auth.users WHERE id=NEW.auth_user_id;
 IF meta ? 'amimaper_admin_bootstrap_operation' AND meta ? 'amimaper_admin_enrollment_operation' THEN
  RAISE EXCEPTION 'Conflicting enrollment markers' USING ERRCODE='42501';
 END IF;
 IF meta ? 'amimaper_admin_bootstrap_operation' THEN
  v_op:=meta->>'amimaper_admin_bootstrap_operation';v_purpose:='admin_bootstrap';
 ELSIF meta ? 'amimaper_admin_enrollment_operation' THEN
  v_op:=meta->>'amimaper_admin_enrollment_operation';v_purpose:='admin_enrollment';
 ELSE RETURN NEW; END IF;
 IF v_op IS NULL THEN RAISE EXCEPTION 'Invalid enrollment marker' USING ERRCODE='42501'; END IF;
 IF v_op !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid enrollment marker' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(671032,1);
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=v_op::uuid FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Audited delivery required' USING ERRCODE='42501'; END IF;
 IF j.auth_user_id IS DISTINCT FROM NEW.auth_user_id OR j.target_id IS DISTINCT FROM NEW.legacy_user_id OR j.purpose IS DISTINCT FROM v_purpose THEN RAISE EXCEPTION 'Delivery identity changed' USING ERRCODE='42501'; END IF;
 IF NOT amimaper_private.admin_handoff_reserved_identity(j.operation_id,NEW.auth_user_id,NEW.legacy_user_id,v_purpose)
 THEN RAISE EXCEPTION 'Enrollment approval no longer valid' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM amimaper_private.admin_handoff_reissues WHERE original_operation=j.operation_id FOR SHARE;
 IF NOT FOUND THEN
  IF j.state<>'consumed' THEN RAISE EXCEPTION 'Delivery not confirmed' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF r.state<>'ready' OR meta->>'amimaper_admin_handoff_reissue' IS DISTINCT FROM r.operation_id::text
 OR NOT EXISTS(SELECT 1 FROM amimaper_private.credential_handoff_journal x WHERE x.operation_id=r.operation_id AND x.auth_user_id=NEW.auth_user_id AND x.target_id=NEW.legacy_user_id AND x.state='consumed')
 OR auth.uid() IS DISTINCT FROM NEW.auth_user_id OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2'
 OR NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.user_id=NEW.auth_user_id AND s.id::text=auth.jwt()->>'session_id' AND s.created_at>r.ready_at)
 OR (SELECT count(*) FROM auth.mfa_factors WHERE user_id=NEW.auth_user_id)<>1
 OR NOT EXISTS(SELECT 1 FROM auth.mfa_factors WHERE user_id=NEW.auth_user_id AND status='verified' AND factor_type='totp' AND created_at>r.ready_at)
 THEN RAISE EXCEPTION 'Reissued delivery and fresh MFA required' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.check_admin_handoff_before_link() FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE TRIGGER amimaper_check_admin_handoff_before_link BEFORE INSERT ON amimaper_private.auth_links
FOR EACH ROW EXECUTE FUNCTION amimaper_private.check_admin_handoff_before_link();

-- Worker issuance links before delivery, but may not begin the mandatory
-- password change until the exact current delivery has been consumed.
ALTER TABLE amimaper_private.first_login_jobs ADD COLUMN handoff_operation uuid,
 ADD COLUMN handoff_purpose text CHECK(handoff_purpose IN ('worker_provision','worker_reissue','worker_recovery','admin_first_login_recovery','admin_mfa_recovery')),
 ADD CHECK((handoff_operation IS NULL)=(handoff_purpose IS NULL));

CREATE FUNCTION amimaper_private.track_worker_handoff_version() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE v_marker text;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT raw_app_meta_data->>'amimaper_provision_operation' INTO v_marker FROM auth.users WHERE id=NEW.auth_user_id;
  IF v_marker IS NOT NULL THEN
   NEW.handoff_operation:=v_marker::uuid;NEW.handoff_purpose:='worker_provision';
  END IF;
  RETURN NEW;
 END IF;
 -- Admin recovery requires the exact new durable disclosure before the
 -- owner can rearm the gate. Previously consumed issuance cannot substitute.
 IF OLD.operation_id IS NOT NULL AND NEW.operation_id IS NULL AND NEW.completed_at IS NULL AND NEW.reissued_at IS DISTINCT FROM OLD.reissued_at THEN
  IF EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=OLD.operation_id AND r.auth_user_id=OLD.auth_user_id AND r.target_id=OLD.target_id AND r.worker_type='관리자' AND r.finished_at IS NULL) THEN
   NEW.handoff_purpose:='admin_first_login_recovery';
  ELSIF EXISTS(SELECT 1 FROM amimaper_private.admin_mfa_recovery_jobs r WHERE r.operation_id=OLD.operation_id AND r.target_auth_id=OLD.auth_user_id AND r.target_id=OLD.target_id AND r.state='enrollment') THEN
   NEW.handoff_purpose:='admin_mfa_recovery';
  END IF;
  IF NEW.handoff_purpose IN ('admin_first_login_recovery','admin_mfa_recovery') THEN
   IF NOT EXISTS(SELECT 1 FROM amimaper_private.credential_handoff_journal h
    WHERE h.operation_id=OLD.operation_id AND h.auth_user_id=OLD.auth_user_id AND h.target_id=OLD.target_id AND h.purpose=NEW.handoff_purpose AND h.state='consumed')
   THEN RAISE EXCEPTION 'Audited administrator recovery delivery required' USING ERRCODE='42501'; END IF;
   NEW.handoff_operation:=OLD.operation_id;
   RETURN NEW;
  END IF;
 END IF;
 IF OLD.handoff_operation IS NULL THEN RETURN NEW; END IF;
 -- Rotation/recovery confirmation atomically replaces the delivery version.
 IF OLD.operation_id IS NOT NULL AND NEW.operation_id IS NULL AND NEW.completed_at IS NULL AND NEW.reissued_at IS DISTINCT FROM OLD.reissued_at THEN
  IF EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=OLD.operation_id AND r.auth_user_id=OLD.auth_user_id AND r.target_id=OLD.target_id AND r.finished_at IS NULL) THEN
   NEW.handoff_purpose:='worker_reissue';
  ELSIF EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=OLD.operation_id AND r.auth_user_id=OLD.auth_user_id AND r.target_id=OLD.target_id AND r.finished_at IS NULL) THEN
   NEW.handoff_purpose:='worker_recovery';
  ELSE RAISE EXCEPTION 'Unknown worker delivery version' USING ERRCODE='42501';
  END IF;
  NEW.handoff_operation:=OLD.operation_id;
 ELSIF NEW.handoff_operation IS DISTINCT FROM OLD.handoff_operation OR NEW.handoff_purpose IS DISTINCT FROM OLD.handoff_purpose THEN
  RAISE EXCEPTION 'Worker delivery version changed' USING ERRCODE='42501';
 END IF;
 IF OLD.operation_id IS NULL AND NEW.operation_id IS NOT NULL AND OLD.completed_at IS NULL THEN
  -- Owner reservation for rotation is permitted even without delivery,
  -- but a still-live previous descriptor must first be retired.
  IF EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=NEW.operation_id AND r.auth_user_id=OLD.auth_user_id AND r.target_id=OLD.target_id AND r.finished_at IS NULL) THEN
   IF EXISTS(SELECT 1 FROM amimaper_private.credential_handoff_journal j WHERE j.operation_id=OLD.handoff_operation AND j.state='issued' AND j.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Retire previous delivery first' USING ERRCODE='55000';
   END IF;
  ELSE
   IF NEW.operation_id=OLD.handoff_operation OR NOT EXISTS(
    SELECT 1 FROM amimaper_private.credential_handoff_journal j WHERE j.operation_id=OLD.handoff_operation AND j.auth_user_id=OLD.auth_user_id AND j.target_id=OLD.target_id AND j.purpose=OLD.handoff_purpose AND j.state='consumed'
   ) THEN RAISE EXCEPTION 'Audited worker delivery required' USING ERRCODE='42501'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.track_worker_handoff_version() FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE TRIGGER amimaper_track_worker_handoff_version BEFORE INSERT OR UPDATE ON amimaper_private.first_login_jobs
FOR EACH ROW EXECUTE FUNCTION amimaper_private.track_worker_handoff_version();

CREATE FUNCTION amimaper_private.worker_handoff_identity(p_operation uuid,p_auth uuid,p_target text,p_purpose text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.first_login_jobs; m jsonb; v_role text;
BEGIN
 PERFORM amimaper_private.provision_acl();
 SELECT u.worker_type INTO v_role FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth AND u.id=p_target AND u.worker_type IN ('계기작업자','모뎀작업자','개통') AND NOT (u.worker_type='개통' AND u.can_view_others IS TRUE) FOR SHARE OF u,l;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth FOR SHARE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM p_target OR j.completed_at IS NOT NULL OR j.operation_id IS NOT NULL
 OR j.handoff_operation IS DISTINCT FROM p_operation OR j.handoff_purpose IS DISTINCT FROM p_purpose THEN RETURN false; END IF;
 SELECT raw_app_meta_data INTO m FROM auth.users WHERE id=p_auth FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM amimaper_private.auth_provision_jobs p WHERE p.auth_user_id=p_auth AND p.target_id=p_target AND p.state='linked' AND p.operation_id::text=m->>'amimaper_provision_operation') THEN RETURN false; END IF;
 IF p_purpose='worker_provision' THEN RETURN j.reissued_at IS NULL AND m->>'amimaper_provision_operation'=p_operation::text; END IF;
 IF p_purpose='worker_reissue' THEN
  RETURN m->>'amimaper_unclaimed_first_login_reissue'=p_operation::text AND EXISTS(SELECT 1 FROM amimaper_private.first_login_reissues r WHERE r.operation_id=p_operation AND r.auth_user_id=p_auth AND r.target_id=p_target AND r.worker_type=v_role AND r.finished_at IS NOT NULL AND r.new_version=j.reissued_at);
 END IF;
 IF p_purpose='worker_recovery' THEN
  RETURN m->>'amimaper_first_login_recovery'=p_operation::text AND EXISTS(SELECT 1 FROM amimaper_private.first_login_recoveries r WHERE r.operation_id=p_operation AND r.auth_user_id=p_auth AND r.target_id=p_target AND r.worker_type=v_role AND r.finished_at IS NOT NULL);
 END IF;
 RETURN false;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.worker_handoff_identity(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION amimaper_private.record_worker_handoff(p_operation uuid,p_auth uuid,p_target text,p_purpose text,p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_auth IS NULL OR p_target IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 1 AND 600000 THEN RAISE EXCEPTION 'Invalid handoff' USING ERRCODE='22023'; END IF;
 IF amimaper_private.worker_handoff_identity(p_operation,p_auth,p_target,p_purpose) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Handoff identity unavailable' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.credential_handoff_journal(operation_id,auth_user_id,target_id,purpose,expires_at)
 VALUES(p_operation,p_auth,p_target,p_purpose,clock_timestamp()+p_ttl_ms*interval '1 millisecond');
 RETURN true;
END $body$;
CREATE FUNCTION amimaper_private.consume_worker_handoff(p_operation uuid,p_auth uuid,p_target text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.credential_handoff_journal;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_operation;
 IF NOT FOUND OR j.state<>'issued' OR j.auth_user_id IS DISTINCT FROM p_auth OR j.target_id IS DISTINCT FROM p_target OR j.expires_at<=clock_timestamp()
 THEN RETURN false; END IF;
 IF amimaper_private.worker_handoff_identity(p_operation,p_auth,p_target,j.purpose) IS DISTINCT FROM true THEN RETURN false; END IF;
 UPDATE amimaper_private.credential_handoff_journal SET state='consumed',ended_at=clock_timestamp(),ended_by=current_user
 WHERE operation_id=p_operation AND state='issued' AND expires_at>clock_timestamp();
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.record_worker_handoff(uuid,uuid,text,text,integer),amimaper_private.consume_worker_handoff(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;

-- Administrator recovery delivery is owner-only and uses the same approval
-- and target checks as the existing recovery workflow. No new public RPC.
CREATE FUNCTION amimaper_private.admin_recovery_handoff_identity(p_operation uuid,p_auth uuid,p_target text,p_purpose text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.first_login_jobs; r amimaper_private.first_login_recoveries; m amimaper_private.admin_mfa_recovery_jobs;
BEGIN
 PERFORM amimaper_private.provision_acl();
 PERFORM pg_advisory_xact_lock(671032,2);
 IF p_purpose='admin_mfa_recovery' THEN
  m:=amimaper_private.admin_mfa_recovery_guard(p_operation);
  IF m.state IS DISTINCT FROM 'enrollment' OR m.target_auth_id IS DISTINCT FROM p_auth OR m.target_id IS DISTINCT FROM p_target THEN RETURN false; END IF;
 END IF;
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_auth AND u.id=p_target AND u.worker_type='관리자' FOR SHARE OF u,l;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO j FROM amimaper_private.first_login_jobs WHERE auth_user_id=p_auth FOR SHARE;
 IF NOT FOUND OR j.target_id IS DISTINCT FROM p_target OR j.completed_at IS NOT NULL OR j.operation_id IS DISTINCT FROM p_operation THEN RETURN false; END IF;
 IF p_purpose='admin_first_login_recovery' THEN
  SELECT * INTO r FROM amimaper_private.first_login_recoveries WHERE operation_id=p_operation AND auth_user_id=p_auth AND target_id=p_target AND worker_type='관리자' AND finished_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM amimaper_private.assert_admin_first_login_recovery(p_auth,p_target,r.previous_operation,p_operation);
  PERFORM 1 FROM auth.users WHERE id=p_auth AND raw_app_meta_data->>'amimaper_first_login_recovery'=p_operation::text FOR SHARE;
  RETURN FOUND;
 ELSIF p_purpose='admin_mfa_recovery' THEN
  PERFORM 1 FROM auth.users WHERE id=p_auth AND raw_app_meta_data->>'amimaper_admin_mfa_recovery'=p_operation::text FOR SHARE;
  RETURN FOUND;
 END IF;
 RETURN false;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.admin_recovery_handoff_identity(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE FUNCTION amimaper_private.record_admin_recovery_handoff(p_operation uuid,p_auth uuid,p_target text,p_purpose text,p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_auth IS NULL OR p_target IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 1 AND 600000 THEN RAISE EXCEPTION 'Invalid handoff' USING ERRCODE='22023'; END IF;
 IF amimaper_private.admin_recovery_handoff_identity(p_operation,p_auth,p_target,p_purpose) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Handoff identity unavailable' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.credential_handoff_journal(operation_id,auth_user_id,target_id,purpose,expires_at)
 VALUES(p_operation,p_auth,p_target,p_purpose,clock_timestamp()+p_ttl_ms*interval '1 millisecond');
 RETURN true;
END $body$;
CREATE FUNCTION amimaper_private.consume_admin_recovery_handoff(p_operation uuid,p_auth uuid,p_target text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE j amimaper_private.credential_handoff_journal;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.credential_handoff_journal WHERE operation_id=p_operation;
 IF NOT FOUND OR j.state<>'issued' OR j.auth_user_id IS DISTINCT FROM p_auth OR j.target_id IS DISTINCT FROM p_target OR j.expires_at<=clock_timestamp()
 THEN RETURN false; END IF;
 IF amimaper_private.admin_recovery_handoff_identity(p_operation,p_auth,p_target,j.purpose) IS DISTINCT FROM true THEN RETURN false; END IF;
 UPDATE amimaper_private.credential_handoff_journal SET state='consumed',ended_at=clock_timestamp(),ended_by=current_user
 WHERE operation_id=p_operation AND state='issued' AND expires_at>clock_timestamp();
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION amimaper_private.record_admin_recovery_handoff(uuid,uuid,text,text,integer),amimaper_private.consume_admin_recovery_handoff(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
ROLLBACK;
