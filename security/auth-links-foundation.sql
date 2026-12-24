-- Applied to production as prepare_private_amimaper_auth_links.
-- Reference only: do not rerun on production.
CREATE SCHEMA amimaper_private;
REVOKE ALL ON SCHEMA amimaper_private FROM PUBLIC, anon, authenticated;
CREATE TABLE amimaper_private.auth_links (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  legacy_user_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE amimaper_private.auth_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE amimaper_private.auth_links FROM PUBLIC, anon, authenticated;
-- No legacy FK yet: existing account rename/delete behavior must remain unchanged.
-- Before enabling authorization, resolve rename/delete/reuse lifecycle and prevent stale links.
-- No credentials, account provisioning, client login switch, or RLS changes to legacy tables.
