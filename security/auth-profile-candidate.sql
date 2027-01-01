-- REVIEW ONLY. Do not apply to production before explicit approval.
-- Requires auth-links-foundation.sql already applied.
-- Transaction fails if links exist: lifecycle migration must be reviewed first.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN
  RAISE EXCEPTION 'Isolated fixture approval required';
 END IF;
END $$;
LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE amimaper_private.auth_links IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM amimaper_private.auth_links) THEN
    RAISE EXCEPTION 'Existing links require lifecycle review';
  END IF;
END $$;
-- Existing account deletion remains possible; it removes the corresponding link.
-- Rename invalidates the link rather than transferring identity silently.
ALTER TABLE amimaper_private.auth_links
  ADD CONSTRAINT auth_links_legacy_fk FOREIGN KEY (legacy_user_id)
  REFERENCES public.users(id) ON DELETE CASCADE ON UPDATE NO ACTION;
CREATE FUNCTION amimaper_private.invalidate_renamed_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.id IS DISTINCT FROM NEW.id THEN
    DELETE FROM amimaper_private.auth_links WHERE legacy_user_id = OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION amimaper_private.invalidate_renamed_link() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER amimaper_invalidate_renamed_link
BEFORE UPDATE OF id ON public.users
FOR EACH ROW EXECUTE FUNCTION amimaper_private.invalidate_renamed_link();

-- No client-supplied ID, role, email, or password.
CREATE FUNCTION public.amimaper_auth_profile()
RETURNS TABLE (id text, data_file text, can_view_others boolean,
  "Group" bigint, category smallint, worker_type text, info text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.data_file, u.can_view_others, u."Group", u.category, u.worker_type, u.info
  FROM amimaper_private.auth_links AS l
  JOIN public.users AS u ON u.id = l.legacy_user_id
  WHERE l.auth_user_id = (SELECT auth.uid());
$$;
REVOKE ALL ON FUNCTION public.amimaper_auth_profile() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.amimaper_auth_profile() TO authenticated;
-- BLOCKER: legacy users table is still writable by anon/authenticated.
-- Never provision real links or trust returned roles for authorization until
-- legacy writes are secured and account password/reset lifecycle is reviewed.
-- Provisioning must use a trusted administrator and verified account ownership.
-- No automatic linking by matching email or client-provided ID.
-- Rollback (requires approval): drop public.amimaper_auth_profile();
-- drop trigger amimaper_invalidate_renamed_link on public.users;
-- drop function amimaper_private.invalidate_renamed_link();
-- alter table amimaper_private.auth_links drop constraint auth_links_legacy_fk;
ROLLBACK;
