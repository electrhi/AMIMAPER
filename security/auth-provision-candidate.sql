-- REVIEW ONLY. Local Auth provisioning after coordinated Auth/RLS transition.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.auth_provision_jobs(
 operation_id uuid PRIMARY KEY, target_id text NOT NULL, actor_id text NOT NULL,
 actor_auth_id uuid NOT NULL, actor_session_id uuid NOT NULL, alias text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','linked','invalidated')),
 auth_user_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz
);
ALTER TABLE amimaper_private.auth_provision_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.auth_provision_jobs FROM PUBLIC,anon,authenticated,service_role,authenticator;
CREATE UNIQUE INDEX auth_provision_one_pending ON amimaper_private.auth_provision_jobs(target_id) WHERE state='pending';
CREATE FUNCTION amimaper_private.provision_acl() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.users'::regclass)
 OR EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated') AND
 (has_any_column_privilege(r.oid,'public.users','INSERT') OR has_any_column_privilege(r.oid,'public.users','UPDATE')
 OR has_table_privilege(r.oid,'public.users','DELETE') OR has_table_privilege(r.oid,'public.users','TRUNCATE')
 OR has_column_privilege(r.oid,'public.users','password','SELECT')))
 THEN RAISE EXCEPTION 'Legacy account writes or credentials are not protected' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.provision_acl() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION amimaper_private.invalidate_provision_target() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  UPDATE amimaper_private.auth_provision_jobs SET state='invalidated',finished_at=clock_timestamp() WHERE target_id=OLD.id AND state='pending';
  RETURN OLD;
 END IF;
 IF OLD.id IS DISTINCT FROM NEW.id OR OLD.worker_type IS DISTINCT FROM NEW.worker_type OR OLD.can_view_others IS DISTINCT FROM NEW.can_view_others THEN
  UPDATE amimaper_private.auth_provision_jobs SET state='invalidated',finished_at=clock_timestamp() WHERE target_id=OLD.id AND state='pending';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.invalidate_provision_target() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER amimaper_invalidate_provision_target BEFORE DELETE OR UPDATE OF id,worker_type,can_view_others ON public.users
FOR EACH ROW EXECUTE FUNCTION amimaper_private.invalidate_provision_target();
CREATE FUNCTION public.amimaper_reserve_auth_provision(p_target text,p_operation uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; t public.users; v_alias text;
BEGIN
 PERFORM amimaper_private.provision_acl();
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_target IS NULL OR p_target<>btrim(p_target) OR octet_length(p_target) NOT BETWEEN 1 AND 64 OR p_target ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid target' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.users WHERE id=p_target FOR UPDATE;
 IF NOT FOUND OR t.worker_type IS NULL OR t.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (t.worker_type='개통' AND t.can_view_others IS TRUE) THEN RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM amimaper_private.auth_links WHERE legacy_user_id=p_target) THEN RAISE EXCEPTION 'Already linked' USING ERRCODE='55000'; END IF;
 v_alias:=encode(sha256(convert_to(p_target,'UTF8')),'hex')||'@amimaper.example.com';
 INSERT INTO amimaper_private.auth_provision_jobs(operation_id,target_id,actor_id,actor_auth_id,actor_session_id,alias)
 VALUES(p_operation,p_target,a.id,auth.uid(),(auth.jwt()->>'session_id')::uuid,v_alias);
 RETURN v_alias;
END $$;
CREATE FUNCTION public.amimaper_finish_auth_provision(p_operation uuid,p_auth_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.auth_provision_jobs; t public.users;
BEGIN
 PERFORM amimaper_private.provision_acl();
 SELECT * INTO j FROM amimaper_private.auth_provision_jobs WHERE operation_id=p_operation;
 IF NOT FOUND OR j.state<>'pending' THEN RAISE EXCEPTION 'No pending provision' USING ERRCODE='55000'; END IF;
 -- Lock actor and target before the job, consistent with reservation/rename.
 PERFORM 1 FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id
 JOIN auth.sessions s ON s.user_id=l.auth_user_id
 WHERE u.id=j.actor_id AND u.worker_type='관리자' AND l.auth_user_id=j.actor_auth_id AND s.id=j.actor_session_id
 AND NOT EXISTS(SELECT 1 FROM amimaper_private.password_reset_jobs r WHERE r.target_auth_id=s.user_id AND (r.completed_at IS NULL OR s.created_at IS NULL OR s.created_at<=r.completed_at))
 FOR SHARE OF u,l,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.users WHERE id=j.target_id FOR UPDATE;
 IF NOT FOUND OR t.worker_type IS NULL OR t.worker_type NOT IN ('계기작업자','모뎀작업자','개통') OR (t.worker_type='개통' AND t.can_view_others IS TRUE) THEN RAISE EXCEPTION 'Target changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM amimaper_private.auth_provision_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF j.state<>'pending' THEN RAISE EXCEPTION 'Target reservation invalidated' USING ERRCODE='55000'; END IF;
 -- Email equality alone is never sufficient. Only the new trusted Auth
 -- creation carries this exact operation marker in server-managed metadata.
 PERFORM 1 FROM auth.users a WHERE a.id=p_auth_user AND a.email=j.alias AND a.email_confirmed_at IS NOT NULL
 AND a.raw_app_meta_data->>'amimaper_provision_operation'=p_operation::text
 AND a.created_at>=j.created_at FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Auth creation not confirmed' USING ERRCODE='42501'; END IF;
 INSERT INTO amimaper_private.auth_links(auth_user_id,legacy_user_id) VALUES(p_auth_user,j.target_id);
 UPDATE amimaper_private.auth_provision_jobs SET state='linked',auth_user_id=p_auth_user,finished_at=clock_timestamp() WHERE operation_id=p_operation;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_reserve_auth_provision(text,uuid),public.amimaper_finish_auth_provision(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.amimaper_reserve_auth_provision(text,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_finish_auth_provision(uuid,uuid) TO service_role;
ROLLBACK;
