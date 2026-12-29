-- REVIEW ONLY: durable geocode batches for a trusted server, not a public dispatcher.
BEGIN;
DO $$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
END $$;
CREATE TABLE amimaper_private.upload_batch_jobs (
 operation_id uuid PRIMARY KEY REFERENCES amimaper_private.upload_stages(operation_id),
 total integer NOT NULL CHECK(total BETWEEN 0 AND 100000),
 processed integer NOT NULL DEFAULT 0 CHECK(processed BETWEEN 0 AND total),
 active_batch uuid UNIQUE, lease_until timestamptz,
 CHECK((active_batch IS NULL)=(lease_until IS NULL))
);
CREATE TABLE amimaper_private.upload_batch_addresses (
 operation_id uuid NOT NULL REFERENCES amimaper_private.upload_batch_jobs(operation_id),
 ordinal integer NOT NULL CHECK(ordinal>0), address text NOT NULL CHECK(octet_length(address) BETWEEN 1 AND 2048),
 attempted boolean NOT NULL DEFAULT false, entry jsonb,
 PRIMARY KEY(operation_id,ordinal), UNIQUE(operation_id,address),
 CHECK(attempted OR entry IS NULL)
);
ALTER TABLE amimaper_private.upload_batch_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE amimaper_private.upload_batch_addresses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.upload_batch_jobs,amimaper_private.upload_batch_addresses FROM PUBLIC,anon,authenticated,service_role;
-- Reuse the existing preparation claim and actor check; do not trust a browser path.
CREATE FUNCTION amimaper_private.upload_batch_actor(p_operation uuid,p_claim uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_stages;
BEGIN
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE='55000'; END IF;
 PERFORM amimaper_private.reset_server_actor(j.actor_auth_id,j.actor_session_id);
 SELECT * INTO j FROM amimaper_private.upload_stages WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_claim IS NULL OR j.preparation_claim IS DISTINCT FROM p_claim OR j.preparation_status IS DISTINCT FROM 'preparing' THEN
  RAISE EXCEPTION 'Preparation claim denied' USING ERRCODE='55000'; END IF;
END $$;
REVOKE ALL ON FUNCTION amimaper_private.upload_batch_actor(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.amimaper_init_upload_batches(p_operation uuid,p_claim uuid,p_addresses jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 IF jsonb_typeof(p_addresses) IS DISTINCT FROM 'array' OR octet_length(p_addresses::text)>16777216 THEN RAISE EXCEPTION 'Invalid queue' USING ERRCODE='22023'; END IF;
 n:=jsonb_array_length(p_addresses);
 IF n>100000 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_addresses) x(v) WHERE jsonb_typeof(v) IS DISTINCT FROM 'string' OR octet_length(v#>>'{}') NOT BETWEEN 1 AND 2048 OR btrim(v#>>'{}')='') THEN RAISE EXCEPTION 'Invalid queue' USING ERRCODE='22023'; END IF;
 INSERT INTO amimaper_private.upload_batch_jobs(operation_id,total) VALUES(p_operation,n);
 INSERT INTO amimaper_private.upload_batch_addresses(operation_id,ordinal,address)
 SELECT p_operation,ord::integer,v#>>'{}' FROM jsonb_array_elements(p_addresses) WITH ORDINALITY x(v,ord);
 RETURN n;
END $$;
CREATE FUNCTION public.amimaper_claim_upload_batch(p_operation uuid,p_claim uuid,p_batch uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_batch_jobs; addresses jsonb;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 SELECT * INTO j FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_batch IS NULL OR j.active_batch IS NOT NULL THEN RAISE EXCEPTION 'Batch pending review or busy' USING ERRCODE='55000'; END IF;
 IF j.processed=j.total THEN RETURN jsonb_build_object('done',true,'processed',j.processed,'total',j.total); END IF;
 SELECT jsonb_agg(address ORDER BY ordinal) INTO addresses FROM amimaper_private.upload_batch_addresses
 WHERE operation_id=p_operation AND ordinal>j.processed AND ordinal<=j.processed+35 AND NOT attempted;
 IF addresses IS NULL OR jsonb_array_length(addresses)<>least(35,j.total-j.processed) THEN RAISE EXCEPTION 'Invalid queue state' USING ERRCODE='55000'; END IF;
 UPDATE amimaper_private.upload_batch_jobs SET active_batch=p_batch,lease_until=clock_timestamp()+interval '3 minutes' WHERE operation_id=p_operation;
 RETURN jsonb_build_object('done',false,'batch_id',p_batch,'processed',j.processed,'total',j.total,'addresses',addresses);
END $$;
CREATE FUNCTION public.amimaper_finish_upload_batch(p_operation uuid,p_claim uuid,p_batch uuid,p_cursor integer,p_results jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j amimaper_private.upload_batch_jobs; n integer;
BEGIN
 PERFORM amimaper_private.upload_batch_actor(p_operation,p_claim);
 SELECT * INTO j FROM amimaper_private.upload_batch_jobs WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR p_batch IS NULL OR j.active_batch IS DISTINCT FROM p_batch OR j.processed IS DISTINCT FROM p_cursor OR j.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'Batch claim denied' USING ERRCODE='55000'; END IF;
 IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' OR octet_length(p_results::text)>2097152 THEN RAISE EXCEPTION 'Invalid batch result' USING ERRCODE='22023'; END IF;
 n:=jsonb_array_length(p_results);
 IF n<>least(35,j.total-j.processed) OR EXISTS(
  SELECT 1 FROM jsonb_array_elements(p_results) WITH ORDINALITY x(v,ord)
  LEFT JOIN amimaper_private.upload_batch_addresses a ON a.operation_id=p_operation AND a.ordinal=j.processed+x.ord
  WHERE a.ordinal IS NULL OR a.attempted OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR v->>'address' IS DISTINCT FROM a.address OR NOT(v?'entry')
   OR (v-'address'-'entry')<>'{}'::jsonb OR jsonb_typeof(v->'entry') NOT IN ('null','object') OR octet_length((v->'entry')::text)>32768
 ) THEN RAISE EXCEPTION 'Result does not match leased addresses' USING ERRCODE='22023'; END IF;
 UPDATE amimaper_private.upload_batch_addresses a SET attempted=true,entry=nullif(x.v->'entry','null'::jsonb)
 FROM jsonb_array_elements(p_results) WITH ORDINALITY x(v,ord)
 WHERE a.operation_id=p_operation AND a.ordinal=j.processed+x.ord;
 UPDATE amimaper_private.upload_batch_jobs SET processed=j.processed+n,active_batch=NULL,lease_until=NULL WHERE operation_id=p_operation;
 RETURN j.processed+n;
END $$;
-- Only the initiating administrator may see counts; no addresses or cache returned.
CREATE FUNCTION public.amimaper_upload_batch_progress(p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.users; j amimaper_private.upload_batch_jobs; p text;
BEGIN
 a:=amimaper_private.work_actor();
 IF a.worker_type IS DISTINCT FROM '관리자' OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'Administrator MFA required' USING ERRCODE='42501'; END IF;
 SELECT b.* INTO j FROM amimaper_private.upload_batch_jobs b JOIN amimaper_private.upload_stages s USING(operation_id)
 WHERE b.operation_id=p_operation AND s.actor_auth_id=auth.uid();
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown operation' USING ERRCODE='42501'; END IF;
 SELECT preparation_status INTO p FROM amimaper_private.upload_stages WHERE operation_id=p_operation;
 RETURN jsonb_build_object('processed',j.processed,'total',j.total,'status',CASE WHEN p='prepared' THEN 'prepared' WHEN p='needs_review' OR (j.active_batch IS NOT NULL AND j.lease_until<=clock_timestamp()) THEN 'needs_review' WHEN j.processed=j.total THEN 'batches_complete' WHEN j.active_batch IS NOT NULL THEN 'processing' ELSE 'queued' END);
END $$;
REVOKE ALL ON FUNCTION public.amimaper_init_upload_batches(uuid,uuid,jsonb),public.amimaper_claim_upload_batch(uuid,uuid,uuid),public.amimaper_finish_upload_batch(uuid,uuid,uuid,integer,jsonb),public.amimaper_upload_batch_progress(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- No automatic lease takeover. A completed chunk is durable; an uncertain chunk
-- requires review. No finalization, publication, work status or assignments here.
ROLLBACK;
