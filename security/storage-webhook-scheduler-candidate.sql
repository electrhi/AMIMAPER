-- REVIEW ONLY. No cron job or Vault secret is created by this file.
-- Requires the reviewed outbox, pg_cron, pg_net and Supabase Vault.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
 IF to_regprocedure('amimaper_private.storage_webhook_tick(text,text)') IS NULL
 OR to_regclass('vault.decrypted_secrets') IS NULL OR to_regclass('cron.job') IS NULL
 OR to_regclass('net.http_request_queue') IS NULL THEN RAISE EXCEPTION 'Scheduler prerequisites missing'; END IF;
END $guard$;

-- Vault does not protect a header once pg_net queues it in plaintext.
-- Refuse dispatch if common API/login roles can read the plaintext surfaces.
-- Deliberately do not change existing extension-wide production grants here.
CREATE FUNCTION amimaper_private.storage_webhook_scheduler_acl() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $acl$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','authenticator') AND
 (has_table_privilege(r.oid,'vault.decrypted_secrets','SELECT')
 OR has_any_column_privilege(r.oid,'vault.decrypted_secrets','SELECT')
 OR has_table_privilege(r.oid,'net.http_request_queue','SELECT')
 OR has_any_column_privilege(r.oid,'net.http_request_queue','SELECT'))) THEN
  RAISE EXCEPTION 'Webhook plaintext access must be restricted';
 END IF;
END $acl$;
REVOKE ALL ON FUNCTION amimaper_private.storage_webhook_scheduler_acl() FROM PUBLIC,anon,authenticated,service_role,authenticator;

-- Only the owner/authorized scheduler role runs this wrapper. Idle ticks do
-- not read secrets, enqueue network traffic or touch the queue rows.
CREATE FUNCTION amimaper_private.storage_webhook_scheduler_tick() RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $tick$
DECLARE target_url text; token text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM amimaper_private.storage_webhook_outbox q
 WHERE (q.state='pending' AND q.next_attempt_at<=clock_timestamp())
 OR (q.state='inflight' AND (q.response_deadline<=clock_timestamp() OR EXISTS(SELECT 1 FROM net._http_response r WHERE r.id=q.request_id)))) THEN RETURN 0; END IF;
 PERFORM amimaper_private.storage_webhook_scheduler_acl();
 SELECT decrypted_secret INTO STRICT target_url FROM vault.decrypted_secrets WHERE name='amimaper_storage_webhook_url';
 SELECT decrypted_secret INTO STRICT token FROM vault.decrypted_secrets WHERE name='amimaper_storage_webhook_token';
 IF target_url IS NULL OR token IS NULL THEN RAISE EXCEPTION 'Webhook configuration missing'; END IF;
 RETURN amimaper_private.storage_webhook_tick(target_url,token);
EXCEPTION WHEN no_data_found OR too_many_rows THEN RAISE EXCEPTION 'Webhook configuration missing or ambiguous';
END $tick$;
REVOKE ALL ON FUNCTION amimaper_private.storage_webhook_scheduler_tick() FROM PUBLIC,anon,authenticated,service_role,authenticator;

-- Explicit registration only; no secret in cron.job.command.
-- The 5-second schedule is reserved for disposable CI, not production.
CREATE FUNCTION amimaper_private.storage_webhook_schedule(p_interval text DEFAULT '* * * * *') RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $schedule$
DECLARE cmd text:='SELECT amimaper_private.storage_webhook_scheduler_tick();';
BEGIN
 PERFORM amimaper_private.storage_webhook_scheduler_acl();
 IF p_interval IS NULL OR p_interval NOT IN ('* * * * *','5 seconds') THEN RAISE EXCEPTION 'Unsupported schedule'; END IF;
 IF p_interval='5 seconds' THEN
  IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'CI schedule only'; END IF;
  cmd:='SET amimaper.reviewed_cutover=''approved-isolated-test''; '||cmd;
 END IF;
 IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='amimaper-storage-webhook') THEN RAISE EXCEPTION 'Webhook job already exists'; END IF;
 RETURN cron.schedule('amimaper-storage-webhook',p_interval,cmd);
END $schedule$;
REVOKE ALL ON FUNCTION amimaper_private.storage_webhook_schedule(text) FROM PUBLIC,anon,authenticated,service_role,authenticator;
ROLLBACK;
