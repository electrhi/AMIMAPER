-- REVIEW ONLY: durable, coalescing Storage webhook outbox; no cron or deployment.
-- Apply after storage-invalidation-candidate.sql, in a disposable stack only.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='storage.objects'::regclass AND tgname='amimaper_storage_inventory_changed' AND tgenabled='O') THEN RAISE EXCEPTION 'Storage invalidation trigger required'; END IF;
END $guard$;
CREATE TABLE amimaper_private.storage_webhook_outbox(
 data_file text PRIMARY KEY, revision bigint NOT NULL DEFAULT 1,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','inflight','done','exhausted','rejected')),
 request_id bigint, response_deadline timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE amimaper_private.storage_webhook_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.storage_webhook_outbox FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX storage_webhook_outbox_due ON amimaper_private.storage_webhook_outbox(next_attempt_at) WHERE state IN ('pending','inflight');

-- Capture only file names, atomically with the Storage mutation. No HTTP or
-- credentials in the trigger. The separate existing trigger invalidates inventory.
CREATE FUNCTION amimaper_private.storage_webhook_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $enqueue$
DECLARE names text[]:=ARRAY[]::text[]; f text;
BEGIN
 IF TG_OP<>'INSERT' THEN IF OLD.bucket_id='excels' THEN names:=array_append(names,OLD.name); END IF; END IF;
 IF TG_OP<>'DELETE' THEN IF NEW.bucket_id='excels' THEN names:=array_append(names,NEW.name); END IF; END IF;
 FOR f IN SELECT DISTINCT regexp_replace(v,'^geoCache_(.+[.]xlsx?)[.]json$','\1','i') FROM unnest(names) v ORDER BY 1 LOOP
  IF f ~* '^[^/]+[.]xlsx?$' AND strpos(f,chr(92))=0 AND f !~* '^geoCache_' THEN
   INSERT INTO amimaper_private.storage_webhook_outbox AS q(data_file) VALUES(f)
   ON CONFLICT(data_file) DO UPDATE SET revision=q.revision+1,attempts=0,state='pending',
    request_id=NULL,response_deadline=NULL,next_attempt_at=clock_timestamp(),changed_at=clock_timestamp();
  END IF;
 END LOOP;
 RETURN NULL;
END $enqueue$;
REVOKE ALL ON FUNCTION amimaper_private.storage_webhook_enqueue() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER amimaper_storage_webhook_enqueue AFTER INSERT OR UPDATE OR DELETE ON storage.objects
FOR EACH ROW EXECUTE FUNCTION amimaper_private.storage_webhook_enqueue();

-- Owner-only scheduler tick. URL and token are supplied by a trusted scheduler,
-- never from an event or browser. The actual scheduler, endpoint and Vault wiring
-- are deliberately not installed. One bounded tick handles at most ten files.
CREATE FUNCTION amimaper_private.storage_webhook_tick(p_url text,p_secret text) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $tick$
DECLARE j record; req bigint; sent integer:=0; now_at timestamptz:=clock_timestamp();
BEGIN
 IF p_url IS NULL OR p_secret IS NULL OR length(p_secret)<32 OR length(p_url)>1024 THEN RAISE EXCEPTION 'Invalid trusted webhook configuration'; END IF;
 IF p_url !~ '^https://' AND NOT (coalesce(current_setting('amimaper.reviewed_cutover',true),'')='approved-isolated-test' AND p_url ~ '^http://(10[.]|172[.]|192[.]168[.])') THEN
  RAISE EXCEPTION 'HTTPS required'; END IF;
 FOR j IN
  SELECT q.*,r.id AS response_id,r.status_code,r.timed_out,r.error_msg
  FROM amimaper_private.storage_webhook_outbox q LEFT JOIN net._http_response r ON r.id=q.request_id
  WHERE (q.state='pending' AND q.next_attempt_at<=now_at)
     OR (q.state='inflight' AND (r.id IS NOT NULL OR q.response_deadline<=now_at))
  ORDER BY q.next_attempt_at,q.data_file LIMIT 10 FOR UPDATE OF q SKIP LOCKED
 LOOP
  IF j.state='inflight' THEN
   IF j.status_code BETWEEN 200 AND 299 AND NOT coalesce(j.timed_out,false) AND j.error_msg IS NULL THEN
    UPDATE amimaper_private.storage_webhook_outbox SET state='done',response_deadline=NULL WHERE data_file=j.data_file;
   ELSIF NOT(j.response_id IS NULL OR coalesce(j.status_code BETWEEN 500 AND 599,false) OR coalesce(j.status_code=429,false) OR coalesce(j.timed_out,false) OR j.error_msg IS NOT NULL) THEN
    UPDATE amimaper_private.storage_webhook_outbox SET state='rejected',response_deadline=NULL WHERE data_file=j.data_file;
   ELSIF j.attempts>=3 THEN
    UPDATE amimaper_private.storage_webhook_outbox SET state='exhausted',response_deadline=NULL WHERE data_file=j.data_file;
   ELSE
    UPDATE amimaper_private.storage_webhook_outbox SET state='pending',request_id=NULL,response_deadline=NULL,
      next_attempt_at=now_at+make_interval(secs=>30*j.attempts) WHERE data_file=j.data_file;
   END IF;
  ELSE
   -- Versioned wake-up, not historical object bytes. The worker reads the
   -- generation already created by the Storage mutation; it never invalidates.
   req:=net.http_post(url:=p_url,
     body:=jsonb_build_object('schema','storage','table','objects','type','UPDATE','record',jsonb_build_object('bucket_id','excels','name',j.data_file),'old_record',NULL,'revision',j.revision::text),
     headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||p_secret),timeout_milliseconds:=15000);
   UPDATE amimaper_private.storage_webhook_outbox SET state='inflight',request_id=req,attempts=attempts+1,
     response_deadline=now_at+interval '45 seconds' WHERE data_file=j.data_file;
   sent:=sent+1;
  END IF;
 END LOOP;
 RETURN sent;
END $tick$;
REVOKE ALL ON FUNCTION amimaper_private.storage_webhook_tick(text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Explicit operator recovery of one exhausted revision. No public RPC, no
-- automatic resurrection of rejected/authentication failures. Preserve valid
-- inventory if publication succeeded but its HTTP response was lost.
CREATE TABLE amimaper_private.storage_webhook_recoveries(
 operation_id uuid PRIMARY KEY, data_file text NOT NULL,
 previous_revision bigint NOT NULL, new_revision bigint NOT NULL,
 previous_generation bigint NOT NULL, new_generation bigint NOT NULL,
 requested_by name NOT NULL, requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(data_file,previous_revision)
);
ALTER TABLE amimaper_private.storage_webhook_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON amimaper_private.storage_webhook_recoveries FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION amimaper_private.recover_storage_webhook(p_file text,p_expected_revision bigint,p_operation uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $recover$
DECLARE j amimaper_private.storage_webhook_outbox; old_g bigint; new_g bigint; new_r bigint;
BEGIN
 IF current_setting('amimaper.reviewed_cutover',true) IS DISTINCT FROM 'approved-isolated-test' THEN RAISE EXCEPTION 'Isolated review only' USING ERRCODE='42501'; END IF;
 IF p_file IS NULL OR octet_length(p_file)>220 OR strpos(p_file,chr(92))>0 OR p_file ~ '[[:cntrl:]/]'
 OR p_file !~* '^[^/]+[.]xlsx$' OR p_file ~* '^geoCache_' OR p_expected_revision IS NULL OR p_expected_revision<1 OR p_operation IS NULL
 THEN RAISE EXCEPTION 'Invalid recovery request' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='excels' AND public=false)
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='storage.objects'::regclass AND tgname='amimaper_storage_inventory_changed' AND tgenabled='O')
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='storage.objects'::regclass AND tgname='amimaper_storage_webhook_enqueue' AND tgenabled='O')
 THEN RAISE EXCEPTION 'Storage recovery prerequisites missing' USING ERRCODE='55000'; END IF;
 -- Same lock order as the Storage mutation: inventory lock, then outbox.
 -- Do not lock storage.objects, or acquire inventory locks from the tick.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_file,0));
 SELECT * INTO j FROM amimaper_private.storage_webhook_outbox WHERE data_file=p_file FOR UPDATE;
 IF NOT FOUND OR j.revision IS DISTINCT FROM p_expected_revision OR j.state<>'exhausted' OR j.attempts<>3
 THEN RAISE EXCEPTION 'Recovery no longer available' USING ERRCODE='55000'; END IF;
 SELECT generation INTO old_g FROM amimaper_private.inventory_generation WHERE data_file=p_file;
 IF old_g IS NULL OR old_g<1 THEN RAISE EXCEPTION 'Missing inventory generation' USING ERRCODE='55000'; END IF;
 -- Advance the fence without deleting rows: a successfully published
 -- inventory may exist even when all response acknowledgements were lost.
 UPDATE amimaper_private.inventory_generation SET generation=generation+1 WHERE data_file=p_file RETURNING generation INTO new_g;
 UPDATE amimaper_private.storage_webhook_outbox SET revision=revision+1,state='pending',attempts=0,
  request_id=NULL,response_deadline=NULL,next_attempt_at=clock_timestamp(),changed_at=clock_timestamp()
 WHERE data_file=p_file RETURNING revision INTO new_r;
 INSERT INTO amimaper_private.storage_webhook_recoveries(operation_id,data_file,previous_revision,new_revision,previous_generation,new_generation,requested_by)
 VALUES(p_operation,p_file,j.revision,new_r,old_g,new_g,current_user);
 RETURN new_r;
END $recover$;
REVOKE ALL ON FUNCTION amimaper_private.recover_storage_webhook(text,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role;
ROLLBACK;
