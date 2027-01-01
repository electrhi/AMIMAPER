-- REVIEW ONLY; load after password-reset-candidate.sql.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
-- The HTTP server verifies the actual JWT with Auth before passing these IDs.
-- The only caller allowed to supply actor/session IDs is the trusted service.
-- A browser cannot reserve a reset and leave an account blocked by itself.
REVOKE ALL ON FUNCTION public.amimaper_begin_password_reset(text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX password_reset_actor_time ON amimaper_private.password_reset_jobs(actor_auth_id,started_at);
CREATE FUNCTION amimaper_private.reset_server_actor(p_actor uuid,p_session uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor_id text;
BEGIN
 PERFORM 1 FROM auth.sessions s WHERE s.id=p_session AND s.user_id=p_actor
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs j WHERE j.target_auth_id=s.user_id AND (j.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=j.completed_at))
 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Session denied' USING ERRCODE='42501'; END IF;
 -- Serialize reservations per administrator, including the rate check.
 SELECT u.id INTO actor_id FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE l.auth_user_id=p_actor AND u.worker_type='관리자' FOR UPDATE OF u,l;
 IF NOT FOUND THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501'; END IF;
 RETURN actor_id;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.reset_server_actor(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.amimaper_begin_password_reset_server(p_actor uuid,p_session uuid,p_target text,p_operation uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor_id text; target_auth uuid;
BEGIN
 actor_id:=amimaper_private.reset_server_actor(p_actor,p_session);
 IF p_operation IS NULL OR p_target IS NULL OR p_target=actor_id THEN RAISE EXCEPTION 'Invalid target' USING ERRCODE='22023'; END IF;
 IF (SELECT count(*) FROM amimaper_private.password_reset_jobs j WHERE j.actor_auth_id=p_actor AND j.started_at>clock_timestamp()-interval '1 minute')>=5 THEN
  RAISE EXCEPTION 'Reset rate exceeded' USING ERRCODE='55000';
 END IF;
 SELECT l.auth_user_id INTO target_auth FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 WHERE u.id=p_target AND u.worker_type IN ('계기작업자','모뎀작업자','개통')
 AND NOT (u.worker_type='개통' AND u.can_view_others IS TRUE) FOR UPDATE OF u,l;
 IF NOT FOUND OR target_auth=p_actor THEN RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs WHERE target_auth_id=target_auth AND completed_at IS NULL) THEN
  RAISE EXCEPTION 'Password reset pending review' USING ERRCODE='55000';
 END IF;
 INSERT INTO amimaper_private.password_reset_jobs(operation_id,actor_auth_id,actor_id,target_auth_id,target_id)
 VALUES(p_operation,p_actor,actor_id,target_auth,p_target);
 RETURN target_auth;
END $$;
CREATE FUNCTION public.amimaper_password_reset_status_server(p_actor uuid,p_session uuid,p_operation uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 PERFORM amimaper_private.reset_server_actor(p_actor,p_session);
 SELECT CASE WHEN j.completed_at IS NULL THEN 'pending_review' ELSE 'completed' END INTO result
 FROM amimaper_private.password_reset_jobs j WHERE j.operation_id=p_operation AND j.actor_auth_id=p_actor;
 RETURN coalesce(result,'not_found');
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_password_reset_server(uuid,uuid,text,uuid),public.amimaper_password_reset_status_server(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- No production grants. CI grants these two functions only to service_role.
ROLLBACK;
