-- REVIEW ONLY. Durable invocation guard for an explicitly invoked trusted worker.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.upload_dispatch (
 operation_id uuid PRIMARY KEY REFERENCES amimaper_private.upload_stages(operation_id),
 invocation_id uuid NOT NULL UNIQUE,
 state text NOT NULL CHECK(state IN ('running','idle','needs_review')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz
);
ALTER TABLE amimaper_private.upload_dispatch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.upload_dispatch FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.amimaper_begin_upload_dispatch(p_operation uuid,p_invocation uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages; x amimaper_private.upload_dispatch;
BEGIN
 IF p_operation IS NULL OR p_invocation IS NULL THEN RAISE EXCEPTION 'Invalid invocation' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 PERFORM 1 FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 SELECT * INTO x FROM amimaper_private.upload_dispatch WHERE operation_id=p_operation FOR UPDATE;
 IF FOUND AND (x.state<>'idle' OR x.invocation_id=p_invocation) THEN RAISE EXCEPTION 'Invocation busy or requires review' USING ERRCODE='55000'; END IF;
 INSERT INTO amimaper_private.upload_dispatch(operation_id,invocation_id,state)
 VALUES(p_operation,p_invocation,'running')
 ON CONFLICT(operation_id) DO UPDATE SET invocation_id=excluded.invocation_id,state='running',started_at=clock_timestamp(),finished_at=NULL;
 RETURN true;
END $$;
CREATE FUNCTION public.amimaper_finish_upload_dispatch(p_operation uuid,p_invocation uuid,p_review boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages;
BEGIN
 IF p_review IS NULL OR p_invocation IS NULL THEN RAISE EXCEPTION 'Invalid outcome' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 PERFORM 1 FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 UPDATE amimaper_private.upload_dispatch SET state=CASE WHEN p_review THEN 'needs_review' ELSE 'idle' END,finished_at=clock_timestamp()
 WHERE operation_id=p_operation AND invocation_id=p_invocation AND state='running';
 IF NOT FOUND THEN RAISE EXCEPTION 'Invocation not active' USING ERRCODE='55000'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.amimaper_begin_upload_dispatch(uuid,uuid),public.amimaper_finish_upload_dispatch(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
-- No timeout takeover or reset API. A dead worker or uncertain response must
-- be reviewed; lower-level RPCs remain service-only and the trusted dispatcher
-- must not bypass this guard. This does not schedule background execution.
ROLLBACK;
