-- REVIEW ONLY. Install after the reviewed profile, work RPC and RLS candidates.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
-- Supabase JWTs may remain cryptographically valid after sign-out.
-- Check the session row and its owner, not just the token's signature/expiry.
-- This does not change Auth's own tables or implement password reset.
CREATE FUNCTION amimaper_private.active_auth_session() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
  SELECT 1 FROM auth.sessions s
  WHERE s.id=CASE WHEN (auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (auth.jwt()->>'session_id')::uuid ELSE NULL END
    AND s.user_id=auth.uid()
 )
$$;
REVOKE ALL ON FUNCTION amimaper_private.active_auth_session() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION amimaper_private.actor_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.id FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id
 WHERE l.auth_user_id=(SELECT auth.uid()) AND (SELECT amimaper_private.active_auth_session())
$$;
CREATE OR REPLACE FUNCTION public.amimaper_auth_profile()
RETURNS TABLE (id text,data_file text,can_view_others boolean,"Group" bigint,category smallint,worker_type text,info text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.id,u.data_file,u.can_view_others,u."Group",u.category,u.worker_type,u.info
 FROM amimaper_private.auth_links l JOIN public.users u ON u.id=l.legacy_user_id
 WHERE l.auth_user_id=(SELECT auth.uid()) AND (SELECT amimaper_private.active_auth_session())
$$;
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
 IF p_file IS NOT NULL AND (a.data_file IS DISTINCT FROM p_file OR btrim(p_file)='' OR lower(btrim(p_file)) IN ('empty','null','none','-')) THEN RAISE EXCEPTION 'Assignment changed' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.work_actor(text) FROM PUBLIC,anon,authenticated;
-- Existing actor_id policies now reject removed sessions on subsequent reads.
-- Already downloaded data, signed URLs and established Realtime connections
-- require separate lifecycle review. No production grants or Auth mutations.
ROLLBACK;
