-- REVIEW ONLY: enforce administrator MFA on shared business authorization.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE OR REPLACE FUNCTION amimaper_private.active_auth_session() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
  SELECT 1 FROM auth.sessions s
  WHERE s.id=CASE WHEN (auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (auth.jwt()->>'session_id')::uuid ELSE NULL END
    AND s.user_id=auth.uid()
    AND (NOT EXISTS(SELECT 1 FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id WHERE l.auth_user_id=s.user_id AND u.worker_type='관리자') OR ((auth.jwt()->>'aal') IS NOT DISTINCT FROM 'aal2' AND EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=s.user_id AND f.status='verified')))
    AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j
      WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
    AND NOT EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j
      WHERE j.auth_user_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 )
$$;
REVOKE ALL ON FUNCTION amimaper_private.active_auth_session() FROM PUBLIC,anon,authenticated;

-- Minimal self-service preflight for a future login screen. No user ID,
-- role, assignment, password, or other account data is returned.
CREATE FUNCTION public.amimaper_login_gate() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_auth uuid:=auth.uid(); a public.users; v_session timestamptz;
BEGIN
 IF v_auth IS NULL THEN RETURN 'unavailable'; END IF;
 SELECT s.created_at INTO v_session FROM auth.sessions s
 WHERE s.user_id=v_auth AND s.id=CASE WHEN (auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (auth.jwt()->>'session_id')::uuid ELSE NULL END;
 IF NOT FOUND OR v_session IS NULL THEN RETURN 'unavailable'; END IF;
 SELECT u.* INTO a FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id WHERE l.auth_user_id=v_auth;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j WHERE j.target_auth_id=v_auth AND (j.completed_at IS NULL OR v_session<=j.completed_at)) THEN RETURN 'unavailable'; END IF;
 IF a.worker_type='관리자' AND ((auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' OR NOT EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=v_auth AND f.status='verified')) THEN RETURN 'mfa_required'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=v_auth AND j.reissued_at IS NOT NULL AND v_session<=j.reissued_at) THEN RETURN 'unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=v_auth AND j.completed_at IS NULL AND j.operation_id IS NOT NULL) THEN RETURN 'review_required'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=v_auth AND j.completed_at IS NULL AND j.handoff_operation IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.credential_handoff_journal h WHERE h.operation_id=j.handoff_operation AND h.auth_user_id=j.auth_user_id AND h.target_id=j.target_id AND h.purpose=j.handoff_purpose AND h.state='consumed')) THEN RETURN 'review_required'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=v_auth AND j.completed_at IS NULL) THEN RETURN 'password_change_required'; END IF;
 IF amimaper_private.active_auth_session() THEN RETURN 'ready'; END IF;
 RETURN 'unavailable';
END $$;
REVOKE ALL ON FUNCTION public.amimaper_login_gate() FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_login_gate() TO authenticated;

-- Owner-only aggregate diagnostic. A registered factor is NOT proof that
-- its custodian can access it. No IDs, emails, secrets or session tokens.
CREATE FUNCTION amimaper_private.admin_recovery_readiness()
RETURNS TABLE(linked_admins bigint,onboarded_admins bigint,configured_for_approval bigint,blocked_initial_or_reset bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $readiness$
 WITH admins AS (
  SELECT l.auth_user_id,
   EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=l.auth_user_id AND j.target_id=u.id AND j.completed_at IS NOT NULL) AS onboarded,
   EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=l.auth_user_id AND f.status='verified' AND f.factor_type='totp') AS totp,
   EXISTS(SELECT 1 FROM amimaper_private.first_login_jobs j WHERE j.auth_user_id=l.auth_user_id AND j.completed_at IS NULL)
   OR EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j WHERE j.target_auth_id=l.auth_user_id AND j.completed_at IS NULL) AS blocked
  FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id
  WHERE u.worker_type='관리자'
 )
 SELECT count(*),count(*) FILTER(WHERE onboarded),count(*) FILTER(WHERE onboarded AND totp AND NOT blocked),count(*) FILTER(WHERE blocked) FROM admins
$readiness$;
REVOKE ALL ON FUNCTION amimaper_private.admin_recovery_readiness() FROM PUBLIC,anon,authenticated,service_role,authenticator;
ROLLBACK;
