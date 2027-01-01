-- REVIEW ONLY. Apply solely to an approved isolated test.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
  RAISE EXCEPTION 'Isolated fixture approval required';
 END IF;
END $$;
CREATE TABLE amimaper_private.profile_edit_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id text NOT NULL, actor_auth_id uuid NOT NULL, target_id text NOT NULL,
 before_profile jsonb NOT NULL, after_profile jsonb NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE amimaper_private.profile_edit_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.profile_edit_audit FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.amimaper_admin_edit_profile(p_target text,p_expected jsonb,p_next jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor public.users; target public.users; old_profile jsonb; next_profile jsonb; role_value text; view_value boolean; group_value bigint; category_value smallint;
BEGIN
 actor:=amimaper_private.work_actor();
 IF actor.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
  RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501';
 END IF;
 IF p_target IS NULL OR p_target=actor.id OR jsonb_typeof(p_next) IS DISTINCT FROM 'object' OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid edit'; END IF;
 IF NOT (p_next ?& ARRAY['worker_type','can_view_others','Group','category']) OR p_next - ARRAY['worker_type','can_view_others','Group','category'] <> '{}'::jsonb THEN RAISE EXCEPTION 'Unexpected fields' USING ERRCODE='22023'; END IF;
 SELECT u.* INTO target FROM public.users u JOIN amimaper_private.auth_links l ON l.legacy_user_id=u.id WHERE u.id=p_target FOR UPDATE OF u;
 IF NOT FOUND OR target.worker_type IS NULL OR target.worker_type NOT IN ('계기작업자','모뎀작업자','개통') THEN RAISE EXCEPTION 'Unsupported target' USING ERRCODE='42501'; END IF;
 old_profile:=jsonb_build_object('worker_type',target.worker_type,'can_view_others',target.can_view_others,'Group',target."Group",'category',target.category);
 IF old_profile IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Profile changed' USING ERRCODE='40001'; END IF;
 role_value:=p_next->>'worker_type';
 IF role_value IS NULL OR role_value NOT IN ('계기작업자','모뎀작업자','개통') OR jsonb_typeof(p_next->'can_view_others') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Unsupported role' USING ERRCODE='42501'; END IF;
 view_value:=(p_next->>'can_view_others')::boolean;
 IF role_value='개통' AND view_value THEN RAISE EXCEPTION 'Ambiguous activation role' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_next->'Group') NOT IN ('number','null') OR jsonb_typeof(p_next->'category') NOT IN ('number','null') THEN RAISE EXCEPTION 'Invalid group/category' USING ERRCODE='22023'; END IF;
 group_value:=(p_next->>'Group')::bigint;
 category_value:=(p_next->>'category')::smallint;
 next_profile:=jsonb_build_object('worker_type',role_value,'can_view_others',view_value,'Group',group_value,'category',category_value);
 IF next_profile=p_expected THEN RETURN next_profile; END IF;
 UPDATE public.users SET worker_type=role_value,can_view_others=view_value,"Group"=group_value,category=category_value WHERE id=p_target;
 INSERT INTO amimaper_private.profile_edit_audit(actor_id,actor_auth_id,target_id,before_profile,after_profile) VALUES(actor.id,auth.uid(),target.id,old_profile,next_profile);
 RETURN next_profile;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_admin_edit_profile(text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
ROLLBACK;
