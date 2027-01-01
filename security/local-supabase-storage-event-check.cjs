// Real Storage API and database-trigger event capture, disposable stack only.
// The event is relayed explicitly into the existing handler, not via pg_net.
// No live HTTP webhook installation or production objects are involved.
const assert=require("node:assert/strict");
const {randomBytes}=require("node:crypto");
const XLSX=require("xlsx");
const {createHandler,eventFiles}=require("./storage-event-candidate.cjs");
async function checkLocalStorageEvents({api,serviceKey,service,admin,worker,sql,expect}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const file="webhook-fixture.xlsx",cacheName="geoCache_"+file+".json",staged="incoming/webhook-fixture.xlsx";
 const secret=randomBytes(32).toString("hex"),bucket=service.storage.from("excels");
 const mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
 const snapshotExisting=()=>sql("SELECT jsonb_build_object('meters',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM public.meters m),'users',(SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM public.users u),'markers',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.custom_markers c),'metadata',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.excel_files e),'inventory',(SELECT jsonb_agg(to_jsonb(i) ORDER BY data_file,meter_id,address) FROM amimaper_private.meter_inventory i WHERE data_file<>'webhook-fixture.xlsx'),'generations',(SELECT jsonb_agg(to_jsonb(g) ORDER BY data_file) FROM amimaper_private.inventory_generation g WHERE data_file<>'webhook-fixture.xlsx'));");
 const baseline=snapshotExisting();
 // Capture minimal real trigger payloads with the official webhook shape.
 // Restrict capture to these synthetic paths; never persist credentials.
 sql("CREATE TABLE amimaper_private.fixture_storage_events(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,payload jsonb NOT NULL); ALTER TABLE amimaper_private.fixture_storage_events ENABLE ROW LEVEL SECURITY; REVOKE ALL ON amimaper_private.fixture_storage_events FROM PUBLIC,anon,authenticated,service_role;");
 sql("CREATE FUNCTION amimaper_private.fixture_capture_storage_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ DECLARE a jsonb; b jsonb; BEGIN IF TG_OP<>'INSERT' THEN a:=jsonb_build_object('bucket_id',OLD.bucket_id,'name',OLD.name); END IF; IF TG_OP<>'DELETE' THEN b:=jsonb_build_object('bucket_id',NEW.bucket_id,'name',NEW.name); END IF; IF (a->>'bucket_id'='excels' AND a->>'name' IN ('webhook-fixture.xlsx','geoCache_webhook-fixture.xlsx.json','incoming/webhook-fixture.xlsx')) OR (b->>'bucket_id'='excels' AND b->>'name' IN ('webhook-fixture.xlsx','geoCache_webhook-fixture.xlsx.json','incoming/webhook-fixture.xlsx')) THEN INSERT INTO amimaper_private.fixture_storage_events(payload) VALUES(jsonb_build_object('schema',TG_TABLE_SCHEMA,'table',TG_TABLE_NAME,'type',TG_OP,'record',b,'old_record',a)); END IF; RETURN NULL; END $$; REVOKE ALL ON FUNCTION amimaper_private.fixture_capture_storage_event() FROM PUBLIC,anon,authenticated,service_role; CREATE TRIGGER fixture_capture_storage_event AFTER INSERT OR UPDATE OR DELETE ON storage.objects FOR EACH ROW EXECUTE FUNCTION amimaper_private.fixture_capture_storage_event();");
 function book(id,lat,lng){
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([["계기번호","주소","lat","lng"],[id,"가상 웹훅 주소",lat,lng]]),"fixture");return XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
 }
 const first=book("01001",36,127),second=book("01002",36.2,127.2),third=book("01003",36.3,127.3);
 function event(type,name){
  assert(["INSERT","UPDATE","DELETE"].includes(type)&&[file,cacheName,staged].includes(name));
  const result=sql("SELECT payload FROM amimaper_private.fixture_storage_events WHERE payload->>'type'='"+type+"' AND coalesce(payload->'record'->>'name',payload->'old_record'->>'name')='"+name+"' ORDER BY id DESC LIMIT 1;");
  assert(result,"Real Storage event not captured: "+type);
  return JSON.parse(result);
 }
 const inventory=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(jsonb_build_object('meter_id',meter_id,'lat',lat,'lng',lng,'no_coord',no_coord) ORDER BY meter_id),'[]'::jsonb) FROM amimaper_private.meter_inventory WHERE data_file='webhook-fixture.xlsx';"));
 const generation=()=>Number(sql("SELECT generation FROM amimaper_private.inventory_generation WHERE data_file='webhook-fixture.xlsx';"));
 async function download(name){
  assert([file,cacheName].includes(name));
  // Test-only authoritative existence check distinguishes deletion from API
  // errors. A production adapter must make the same distinction safely.
  if(sql("SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name='"+name+"';")==="0")return null;
  const blob=expect(await bucket.download(name));return Buffer.from(await blob.arrayBuffer());
 }
 let reads=0,mutate=false;
 const snapshot=async name=>{
  assert.equal(name,file);
  const a={workbook:await download(file),cache:await download(cacheName)};
  reads++;
  if(mutate&&reads===1)expect(await bucket.update(file,third,{contentType:mime,upsert:false}));
  return a;
 };
 const rpc=async(name,args)=>{
  assert(["amimaper_begin_inventory","amimaper_publish_generation"].includes(name));assert.equal(args.p_file,file);
  return expect(await service.rpc(name,args));
 };
 // Historical raw-event fixtures deliberately exercise the old generation-start
 // semantics. The reusable server below does not have this invalidating RPC.
 const handle=createHandler({secret,snapshot,rpc,generationFor:file=>rpc("amimaper_begin_inventory",{p_file:file})});
 const deliver=e=>handle(secret,e);
 expect(await bucket.upload(staged,first,{contentType:mime,upsert:false}));
 assert.deepEqual(eventFiles(event("INSERT",staged)),[]);
 await deliver(event("INSERT",staged));assert.equal(reads,0);assert.deepEqual(inventory(),[]);
 expect(await bucket.upload(file,first,{contentType:mime,upsert:false}));
 const insert=event("INSERT",file),initial=generation();
 assert(initial>0);assert.deepEqual(inventory(),[]);
 await assert.rejects(handle("invalid-fixture-secret",insert),/Unauthorized/);
 assert.equal(generation(),initial);assert.equal(reads,0);
 for(const client of [admin,worker]){
  const denied=await client.rpc("amimaper_begin_inventory",{p_file:file});
  assert.equal(denied.error?.code,"42501");
 }
 await deliver(insert);
 assert.deepEqual(inventory(),[{meter_id:"01001",lat:36,lng:127,no_coord:false}]);
 const prior=generation();
 expect(await bucket.update(file,second,{contentType:mime,upsert:false}));
 assert(generation()>prior);assert.deepEqual(inventory(),[],"Storage replacement must invalidate immediately");
 const stale=await service.rpc("amimaper_publish_generation",{p_file:file,p_generation:prior,p_rows:[{meter_id:"01001",address:"가상 웹훅 주소",lat:36,lng:127,no_coord:false}]});
 assert.equal(stale.error?.code,"42501");
 await deliver(event("UPDATE",file));
 assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
 console.log("PASS real Storage INSERT/UPDATE, immediate invalidation, authenticated handler and stale-generation denial");
 const beforeCache=generation();
 expect(await bucket.upload(cacheName,Buffer.from("{}"),{contentType:"application/json",upsert:false}));
 assert(generation()>beforeCache);assert.deepEqual(inventory(),[]);
 await deliver(event("INSERT",cacheName));
 assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
 // A different real workbook arrives between the two handler snapshots.
 reads=0;mutate=true;
 await assert.rejects(deliver(event("UPDATE",file)),/Snapshot changed/);
 mutate=false;
 assert.deepEqual(inventory(),[],"Changed snapshots must not publish stale inventory");
 await deliver(event("UPDATE",file));
 assert.deepEqual(inventory(),[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}]);
 // Out-of-order delivery must read current bytes rather than restore the old data.
 await deliver(insert);
 assert.deepEqual(inventory(),[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}]);
 expect(await bucket.remove([file]));
 assert.deepEqual(inventory(),[]);
 await deliver(event("DELETE",file));await deliver(insert);
 assert.deepEqual(inventory(),[],"Late INSERT must not restore deleted inventory");
 expect(await bucket.remove([cacheName,staged]));
 await deliver(event("DELETE",cacheName));
 assert.deepEqual(inventory(),[]);
 assert.equal(snapshotExisting(),baseline,"Existing records or other dataset generations changed");
 console.log("PASS real Storage cache event, concurrent snapshot change, late event, deletion and preservation of existing datasets");
 // Separate real HTTP delivery phase, retaining all direct-relay assertions above.
 // Discover the gateway of the actual disposable database container.
 // Do not assume the SQL client peer is the Docker bridge interface.
 const http=require("node:http"),os=require("node:os");
 const {execFileSync}=require("node:child_process");
 const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8",timeout:10000}).trim();
 const ids=docker("ps","--filter","publish=54322","--format","{{.ID}}").split("\n").filter(Boolean);
 assert.equal(ids.length,1,"Expected one local database container on port 54322");
 const dbInfo=JSON.parse(docker("inspect",ids[0]))[0];
 assert(dbInfo.Name.startsWith("/supabase_db_"),"Unexpected database container");
 const addresses=Object.values(os.networkInterfaces()).flat().map(i=>i.address);
 const isPrivate=ip=>{const a=String(ip).split(".").map(Number);return a.length===4&&a.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&(a[0]===10||(a[0]===172&&a[1]>=16&&a[1]<=31)||(a[0]===192&&a[1]===168));};
 const host=Object.values(dbInfo.NetworkSettings.Networks).map(n=>n.Gateway).find(ip=>isPrivate(ip)&&addresses.includes(ip));
 assert(host,"Expected private Docker gateway on local runner");
 console.log("PASS isolated database Docker gateway discovery");
 let fail=false,requests=0;
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.method!=="POST"||req.url!=="/fixture-storage"){res.writeHead(404).end();return;}
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>16384){res.writeHead(413).end();return;}chunks.push(chunk);}
   const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
   if(req.headers.authorization!=="Bearer "+secret){res.writeHead(401).end();return;}
   requests++;
   if(fail){res.writeHead(503).end();return;}
   await handle(secret,payload);
   res.writeHead(204).end();
  }catch{res.writeHead(500).end();}
 });
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,host,resolve);});
 try{
  const url="http://"+host+":"+server.address().port+"/fixture-storage";
  const quote=v=>"'"+String(v).replace(/'/g,"''")+"'";
  const headers=quote(JSON.stringify({"Content-Type":"application/json",Authorization:"Bearer "+secret}))+"::jsonb";
  sql("CREATE EXTENSION IF NOT EXISTS pg_net; CREATE TABLE amimaper_private.fixture_http_attempts(event_id bigint NOT NULL,request_id bigint NOT NULL); ALTER TABLE amimaper_private.fixture_http_attempts ENABLE ROW LEVEL SECURITY; REVOKE ALL ON amimaper_private.fixture_http_attempts FROM PUBLIC,anon,authenticated,service_role;");
  // Relay after capture, in the same Storage transaction. The pg_net worker
  // dispatches only after commit. Staged paths do not enter the HTTP queue.
  sql("CREATE FUNCTION amimaper_private.fixture_send_http() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fixture$ BEGIN IF coalesce(NEW.payload->'record'->>'name',NEW.payload->'old_record'->>'name') IN ('webhook-fixture.xlsx','geoCache_webhook-fixture.xlsx.json') THEN INSERT INTO amimaper_private.fixture_http_attempts VALUES(NEW.id,net.http_post(url:="+quote(url)+",body:=NEW.payload,headers:="+headers+",timeout_milliseconds:=15000)); END IF; RETURN NULL; END $fixture$; REVOKE ALL ON FUNCTION amimaper_private.fixture_send_http() FROM PUBLIC,anon,authenticated,service_role; CREATE TRIGGER fixture_send_http AFTER INSERT ON amimaper_private.fixture_storage_events FOR EACH ROW EXECUTE FUNCTION amimaper_private.fixture_send_http();");
  const latest=()=>sql("SELECT coalesce(max(request_id),0) FROM amimaper_private.fixture_http_attempts;");
  async function result(id,code){
   assert(String(id).length>0&&Array.from(String(id)).every(c=>c>="0"&&c<="9")&&id!=="0","Invalid pg_net request ID");
   const deadline=Date.now()+25000;
   while(Date.now()<deadline){
    const row=sql("SELECT jsonb_build_object('status',status_code,'timed_out',timed_out,'error',error_msg) FROM net._http_response WHERE id="+id+";");
    if(row){const data=JSON.parse(row);assert.equal(data.status,code,"Unexpected pg_net HTTP status; timeout="+Boolean(data.timed_out)+" transport error="+Boolean(data.error));assert(!data.timed_out&&!data.error,"pg_net transport failed");return;}
    await new Promise(r=>setTimeout(r,200));
   }
   throw Error("Fixture pg_net HTTP response deadline exceeded");
  }
  async function automatic(operation,code=204){
   const old=latest();expect(await operation());const id=latest();assert.notEqual(id,old,"Storage event did not enqueue HTTP");
   await result(id,code);return id;
  }
  const before=latest(),beforeRequests=requests;
  expect(await bucket.upload(staged,first,{contentType:mime,upsert:false}));
  assert.equal(latest(),before);assert.equal(requests,beforeRequests);
  await automatic(()=>bucket.upload(file,first,{contentType:mime,upsert:false}));
  assert.deepEqual(inventory(),[{meter_id:"01001",lat:36,lng:127,no_coord:false}]);
  // Bad authorization travels through the real HTTP transport, too.
  const unauthorized=sql("SELECT net.http_post(url:="+quote(url)+",body:="+quote(JSON.stringify(event("INSERT",file)))+"::jsonb,headers:='{\"Content-Type\":\"application/json\",\"Authorization\":\"Bearer invalid\"}'::jsonb);");
  const g=generation();await result(unauthorized,401);assert.equal(generation(),g);
  fail=true;
  const failed=await automatic(()=>bucket.update(file,second,{contentType:mime,upsert:false}),503);
  assert.deepEqual(inventory(),[],"Failed delivery must leave old inventory invalidated");
  // Recover by replaying the captured event after the endpoint returns.
  // This is explicit operator-style recovery, NOT a production retry worker.
  fail=false;
  const replay=sql("INSERT INTO amimaper_private.fixture_http_attempts(event_id,request_id) SELECT e.id,net.http_post(url:="+quote(url)+",body:=e.payload,headers:="+headers+",timeout_milliseconds:=15000) FROM amimaper_private.fixture_storage_events e JOIN amimaper_private.fixture_http_attempts a ON a.event_id=e.id WHERE a.request_id="+failed+" RETURNING request_id;");
  await result(replay,204);
  assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
  // Bounded automatic retry fixture: a durable event ledger is independent of
  // pg_net response retention. Never retry authentication failures.
  sql("CREATE TABLE amimaper_private.fixture_retry_ledger(event_id bigint PRIMARY KEY,request_id bigint NOT NULL,attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 3),response_deadline timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '45 seconds'),state text NOT NULL CHECK(state IN ('pending','done','exhausted','rejected'))); ALTER TABLE amimaper_private.fixture_retry_ledger ENABLE ROW LEVEL SECURITY; REVOKE ALL ON amimaper_private.fixture_retry_ledger FROM PUBLIC,anon,authenticated,service_role;");
  const retryHeaders=headers;
  sql("CREATE FUNCTION amimaper_private.fixture_retry_tick() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $retry$ DECLARE j record; next_id bigint; sent integer:=0; BEGIN FOR j IN SELECT l.event_id,l.attempts,e.payload,r.id AS response_id,r.status_code,r.timed_out,r.error_msg FROM amimaper_private.fixture_retry_ledger l JOIN amimaper_private.fixture_storage_events e ON e.id=l.event_id LEFT JOIN net._http_response r ON r.id=l.request_id WHERE l.state='pending' AND (r.id IS NOT NULL OR l.response_deadline<=clock_timestamp()) FOR UPDATE OF l SKIP LOCKED LOOP IF j.status_code BETWEEN 200 AND 299 AND NOT coalesce(j.timed_out,false) AND j.error_msg IS NULL THEN UPDATE amimaper_private.fixture_retry_ledger SET state='done' WHERE event_id=j.event_id; ELSIF NOT (j.response_id IS NULL OR coalesce(j.status_code BETWEEN 500 AND 599,false) OR coalesce(j.status_code=429,false) OR coalesce(j.timed_out,false) OR j.error_msg IS NOT NULL) THEN UPDATE amimaper_private.fixture_retry_ledger SET state='rejected' WHERE event_id=j.event_id; ELSIF j.attempts>=3 THEN UPDATE amimaper_private.fixture_retry_ledger SET state='exhausted' WHERE event_id=j.event_id; ELSE next_id:=net.http_post(url:="+quote(url)+",body:=j.payload,headers:="+retryHeaders+",timeout_milliseconds:=15000); UPDATE amimaper_private.fixture_retry_ledger SET request_id=next_id,attempts=attempts+1,response_deadline=clock_timestamp()+interval '45 seconds' WHERE event_id=j.event_id; sent:=sent+1; END IF; END LOOP; RETURN sent; END $retry$; REVOKE ALL ON FUNCTION amimaper_private.fixture_retry_tick() FROM PUBLIC,anon,authenticated,service_role;");
  const tick=()=>Number(sql("SELECT amimaper_private.fixture_retry_tick();"));
  const track=id=>sql("INSERT INTO amimaper_private.fixture_retry_ledger(event_id,request_id,attempts,state) SELECT event_id,request_id,1,'pending' FROM amimaper_private.fixture_http_attempts WHERE request_id="+id+";");
  const ledger=id=>JSON.parse(sql("SELECT jsonb_build_object('request',l.request_id::text,'attempts',l.attempts,'state',l.state) FROM amimaper_private.fixture_retry_ledger l JOIN amimaper_private.fixture_http_attempts a ON a.event_id=l.event_id WHERE a.request_id="+id+";"));
  fail=true;
  const retryStart=await automatic(()=>bucket.update(file,third,{contentType:mime,upsert:false}),503);
  track(retryStart);assert.deepEqual(inventory(),[]);
  assert.equal(tick(),1);const attempt2=ledger(retryStart);
  assert.equal(attempt2.attempts,2);await result(attempt2.request,503);
  fail=false;
  assert.equal(tick(),1);const attempt3=ledger(retryStart);
  assert.equal(attempt3.attempts,3);await result(attempt3.request,204);
  assert.equal(tick(),0);assert.equal(ledger(retryStart).state,"done");
  assert.equal(tick(),0);assert.equal(ledger(retryStart).request,attempt3.request);
  assert.deepEqual(inventory(),[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}]);
  fail=true;
  const exhausted=await automatic(()=>bucket.update(file,first,{contentType:mime,upsert:false}),503);
  track(exhausted);
  for(let i=2;i<=3;i++){assert.equal(tick(),1);const a=ledger(exhausted);assert.equal(a.attempts,i);await result(a.request,503);}
  assert.equal(tick(),0);assert.equal(ledger(exhausted).state,"exhausted");
  assert.deepEqual(inventory(),[]);
  fail=false;assert.equal(tick(),0);assert.equal(ledger(exhausted).attempts,3);
  // Restore using a fresh valid Storage event, never an exhausted stale payload.
  await automatic(()=>bucket.update(file,second,{contentType:mime,upsert:false}));
  assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
  // A completed request whose pg_net response is lost must not remain pending
  // forever. Use a real HTTP failure, then remove only its fixture response.
  fail=true;
  const missing=await automatic(()=>bucket.update(file,third,{contentType:mime,upsert:false}),503);
  track(missing);
  sql("DELETE FROM net._http_response WHERE id="+missing+";");
  assert.equal(tick(),0,"Do not retry before the response deadline");
  assert.equal(ledger(missing).attempts,1);
  sql("UPDATE amimaper_private.fixture_retry_ledger SET response_deadline=clock_timestamp()-interval '1 second' WHERE request_id="+missing+";");
  fail=false;
  assert.equal(tick(),1);const recovered=ledger(missing);
  assert.equal(recovered.attempts,2);await result(recovered.request,204);
  assert.equal(tick(),0);assert.equal(ledger(missing).state,"done");
  assert.deepEqual(inventory(),[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}]);
  // A fresh event restores the second workbook; use its captured payload for
  // a real unauthorized request and prove it is terminal, not retried.
  const valid=await automatic(()=>bucket.update(file,second,{contentType:mime,upsert:false}));
  const bad=sql("INSERT INTO amimaper_private.fixture_http_attempts(event_id,request_id) SELECT e.id,net.http_post(url:="+quote(url)+",body:=e.payload,headers:="+quote(JSON.stringify({"Content-Type":"application/json",Authorization:"Bearer invalid"}))+"::jsonb,timeout_milliseconds:=15000) FROM amimaper_private.fixture_storage_events e JOIN amimaper_private.fixture_http_attempts a ON a.event_id=e.id WHERE a.request_id="+valid+" RETURNING request_id;");
  const beforeDenied=generation();await result(bad,401);track(bad);
  assert.equal(tick(),0);assert.equal(ledger(bad).state,"rejected");
  assert.equal(tick(),0);assert.equal(ledger(bad).attempts,1);
  assert.equal(generation(),beforeDenied);
  assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
  console.log("PASS real pg_net lost response deadline recovery and terminal HTTP 401 without retry");
  sql("DROP FUNCTION amimaper_private.fixture_retry_tick();");
  console.log("PASS real pg_net bounded retry, successful third attempt, terminal exhaustion, duplicate tick suppression and fresh-event recovery");
  await automatic(()=>bucket.upload(cacheName,Buffer.from("{}"),{contentType:"application/json",upsert:false}));
  assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
  await automatic(()=>bucket.remove([file]));assert.deepEqual(inventory(),[]);
  const late=sql("SELECT net.http_post(url:="+quote(url)+",body:="+quote(JSON.stringify(insert))+"::jsonb,headers:="+headers+",timeout_milliseconds:=15000);");
  await result(late,204);assert.deepEqual(inventory(),[]);
  await automatic(()=>bucket.remove([cacheName]));
  expect(await bucket.remove([staged]));
  assert.equal(snapshotExisting(),baseline,"HTTP delivery/recovery changed existing records");
  console.log("PASS real pg_net automatic HTTP delivery, unauthorized rejection, HTTP 503 invalidation, explicit replay recovery, late event and existing data preservation");
  // Apply the reusable outbox candidate itself, not a copy of its SQL.
  // Keep the earlier fixture checks intact; disable its sender to avoid dual delivery.
  sql("DROP TRIGGER fixture_send_http ON amimaper_private.fixture_storage_events;");
  const candidate=require("node:fs").readFileSync(require("node:path").join(__dirname,"storage-webhook-outbox-candidate.sql"),"utf8").trimEnd();
  assert(candidate.endsWith("ROLLBACK;"));
  sql("SET amimaper.reviewed_cutover='approved-isolated-test';\n"+candidate.slice(0,-9)+"COMMIT;");
  for(const role of ["anon","authenticated","service_role"]){
   assert.equal(sql("SELECT has_function_privilege('"+role+"','amimaper_private.storage_webhook_tick(text,text)','EXECUTE') OR has_table_privilege('"+role+"','amimaper_private.storage_webhook_outbox','SELECT');"),"f");
  }
  const outbox=()=>JSON.parse(sql("SELECT jsonb_build_object('revision',revision,'attempts',attempts,'state',state,'request',request_id::text) FROM amimaper_private.storage_webhook_outbox WHERE data_file='webhook-fixture.xlsx';"));
  const outboxTick=()=>Number(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_tick("+quote(url)+","+quote(secret)+");"));
  const prevRequests=requests;
  expect(await bucket.upload(staged,first,{contentType:mime,upsert:false}));
  assert.equal(sql("SELECT count(*) FROM amimaper_private.storage_webhook_outbox;"),"0");
  expect(await bucket.upload(file,first,{contentType:mime,upsert:false}));
  const rev=outbox().revision;
  expect(await bucket.update(file,second,{contentType:mime,upsert:false}));
  assert(outbox().revision>rev);assert.equal(outbox().attempts,0);
  assert.equal(requests,prevRequests);assert.deepEqual(inventory(),[]);
  fail=true;
  assert.equal(outboxTick(),1);let queued=outbox();assert.equal(queued.attempts,1);
  await result(queued.request,503);assert.equal(outboxTick(),0);
  assert.equal(outbox().state,"pending");assert.equal(outboxTick(),0,"Backoff must block immediate retry");
  assert.deepEqual(inventory(),[]);
  sql("UPDATE amimaper_private.storage_webhook_outbox SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE data_file='webhook-fixture.xlsx';");
  fail=false;
  assert.equal(outboxTick(),1);queued=outbox();assert.equal(queued.attempts,2);
  await result(queued.request,204);assert.equal(outboxTick(),0);assert.equal(outbox().state,"done");
  assert.equal(outboxTick(),0);
  assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
  expect(await bucket.remove([file]));
  assert.equal(outbox().state,"pending");assert.equal(outbox().attempts,0);
  assert.equal(outboxTick(),1);await result(outbox().request,204);assert.equal(outboxTick(),0);
  assert.equal(outbox().state,"done");assert.deepEqual(inventory(),[]);
  expect(await bucket.remove([staged]));
  assert.equal(snapshotExisting(),baseline,"Durable outbox changed existing records");
  console.log("PASS reusable outbox regression before scheduler setup");
  // Exercise the actual scheduler and Vault on the disposable DB; no hosted job.
  sql("CREATE EXTENSION IF NOT EXISTS pg_cron; CREATE SCHEMA IF NOT EXISTS vault; CREATE EXTENSION IF NOT EXISTS supabase_vault WITH SCHEMA vault;");
  console.log("PASS local scheduler extension prerequisites");
  // Inspect effective grants before changing the two disposable relations.
  // REVOKE issued by postgres need not remove grants made by a different
  // grantor. Use the verified local DB container's admin via its Unix socket.
  // No connection strings, credentials, or row values are printed.
  const {spawnSync}=require("node:child_process");
  function fixtureAdmin(input){
   const check=spawnSync("docker",["exec","-i",ids[0],"psql","-U","supabase_admin","-d","postgres","-X","-q","-A","-t","-v","ON_ERROR_STOP=1"],{input,encoding:"utf8",timeout:15000,maxBuffer:1024*1024});
   if(check.status!==0)throw Error("Disposable database ACL administration failed (exit "+String(check.status)+")");
   return check.stdout.trim();
  }
  assert.equal(fixtureAdmin("SELECT current_user='supabase_admin' AND (SELECT rolsuper FROM pg_roles WHERE rolname=current_user);"),"t","Expected disposable superuser");
  const plainAcl=()=>sql("SELECT jsonb_agg(jsonb_build_object('role',rolname,'vault',has_any_column_privilege(oid,'vault.decrypted_secrets','SELECT'),'queue',has_any_column_privilege(oid,'net.http_request_queue','SELECT'),'read_all',pg_has_role(oid,'pg_read_all_data','USAGE')) ORDER BY rolname) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','authenticator');");
  console.log("Fixture plaintext ACL before: "+plainAcl());
  fixtureAdmin("BEGIN; DO $acl$ DECLARE r record; BEGIN FOR r IN SELECT DISTINCT n.nspname,c.relname,a.attname,x.grantor,x.grantee FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL (SELECT NULL::name AS attname,c.relacl AS acl UNION ALL SELECT a.attname,a.attacl FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) a CROSS JOIN LATERAL aclexplode(a.acl) x WHERE c.oid IN ('vault.decrypted_secrets'::regclass,'net.http_request_queue'::regclass) AND x.privilege_type='SELECT' AND x.grantee<>c.relowner AND (x.grantee=0 OR EXISTS(SELECT 1 FROM pg_roles z WHERE z.rolname IN ('anon','authenticated','service_role','authenticator') AND CASE WHEN x.grantee=0 THEN false ELSE pg_has_role(z.oid,x.grantee,'USAGE') END)) LOOP EXECUTE format('SET LOCAL ROLE %I',pg_get_userbyid(r.grantor)); EXECUTE format('REVOKE SELECT%s ON %I.%I FROM %s CASCADE',CASE WHEN r.attname IS NULL THEN '' ELSE format(' (%I)',r.attname) END,r.nspname,r.relname,CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END); RESET ROLE; END LOOP; END $acl$; COMMIT;");
  console.log("Fixture plaintext ACL after: "+plainAcl());
  console.log("PASS local plaintext relation grant setup");
  const scheduler=require("node:fs").readFileSync(require("node:path").join(__dirname,"storage-webhook-scheduler-candidate.sql"),"utf8").trimEnd();
  assert(scheduler.endsWith("ROLLBACK;"));
  sql("SET amimaper.reviewed_cutover='approved-isolated-test';\n"+scheduler.slice(0,-9)+"COMMIT;");
  console.log("PASS scheduler candidate SQL installation");
  for(const role of ["anon","authenticated","service_role","authenticator"]){
   const acl=JSON.parse(sql("SELECT jsonb_build_object('tick',has_function_privilege('"+role+"','amimaper_private.storage_webhook_scheduler_tick()','EXECUTE'),'schedule',has_function_privilege('"+role+"','amimaper_private.storage_webhook_schedule(text)','EXECUTE'),'vault',has_any_column_privilege('"+role+"','vault.decrypted_secrets','SELECT'),'queue',has_any_column_privilege('"+role+"','net.http_request_queue','SELECT'));"));
   console.log("Scheduler ACL "+role+": "+JSON.stringify(acl));
   assert.deepEqual(acl,{tick:false,schedule:false,vault:false,queue:false},"Unexpected scheduler ACL: "+role);
  }
  console.log("PASS scheduler API and plaintext ACL checks");
  const idleRequests=requests;
  assert.equal(sql("SELECT amimaper_private.storage_webhook_scheduler_tick();"),"0");
  assert.equal(requests,idleRequests);
  expect(await bucket.upload(file,third,{contentType:mime,upsert:false}));
  assert.deepEqual(inventory(),[]);assert.equal(outbox().state,"pending");
  // A misconfigured scheduler cannot consume or lose a pending event.
  sql("DO $test$ BEGIN BEGIN PERFORM amimaper_private.storage_webhook_scheduler_tick(); RAISE EXCEPTION 'missing Vault configuration accepted'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Webhook configuration missing or ambiguous' THEN RAISE; END IF; END; END $test$;");
  assert.equal(outbox().attempts,0);
  sql("SELECT vault.create_secret("+quote(url)+",'amimaper_storage_webhook_url'); SELECT vault.create_secret("+quote(secret)+",'amimaper_storage_webhook_token');");
  console.log("PASS idle scheduler, missing Vault configuration and fixture secret setup");
  const job=sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_schedule('5 seconds');");
  assert(job&&Array.from(job).every(c=>c>="0"&&c<="9"),"Expected numeric cron job ID");
  console.log("PASS cron job registration");
  try{
   const command=sql("SELECT command FROM cron.job WHERE jobid="+job+";");
   assert(command.includes("storage_webhook_scheduler_tick()")&&!command.includes(secret)&&!command.includes(url),"Cron must not store credentials");
   const deadline=Date.now()+40000;
   while(outbox().state!=="done"&&Date.now()<deadline)await new Promise(r=>setTimeout(r,300));
   if(outbox().state!=="done"){
    const safe=sql("SELECT coalesce(jsonb_agg(jsonb_build_object('status',status,'started',start_time IS NOT NULL,'finished',end_time IS NOT NULL) ORDER BY runid),'[]'::jsonb) FROM cron.job_run_details WHERE jobid="+job+";");
    console.log("Cron diagnostic (no command or credentials): "+safe);
   }
   assert.equal(outbox().state,"done","Actual pg_cron job must complete queued HTTP delivery");
   assert.equal(outbox().attempts,1);
   assert.deepEqual(inventory(),[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}]);
   const completedRequests=requests;
   await new Promise(r=>setTimeout(r,6000));
   assert.equal(requests,completedRequests,"Idle cron tick sent redundant HTTP");
  }finally{
   assert.equal(sql("SELECT cron.unschedule("+job+"::bigint);"),"t");
  }
  assert.equal(sql("SELECT count(*) FROM cron.job WHERE jobname='amimaper-storage-webhook';"),"0");
  // A scoped rollback/recovery drill: stop automatic dispatch, change only
  // synthetic Storage data, then back up the pending queue and existing records.
  // pg_dump/pg_restore operate only inside the previously verified CI container.
  expect(await bucket.update(file,second,{contentType:mime,upsert:false}));
  assert.equal(outbox().state,"pending");assert.equal(outbox().attempts,0);
  const pausedRequests=requests;
  await new Promise(r=>setTimeout(r,6000));
  assert.equal(requests,pausedRequests,"Stopped cron must not dispatch new work");
  assert.deepEqual(inventory(),[]);
  const paused=outbox();
  const tables=["public.users","public.meters","public.custom_markers","public.excel_files","amimaper_private.meter_inventory","amimaper_private.inventory_generation","amimaper_private.storage_webhook_outbox"];
  // Compare row multisets without exposing fixture row data or passwords.
  const digestQuery="SELECT jsonb_build_object("+tables.map(t=>quote(t)+",(SELECT jsonb_build_object('count',count(*),'digest',md5(coalesce(string_agg(to_jsonb(x)::text,E'\\n' ORDER BY to_jsonb(x)::text),''))) FROM "+t+" x)").join(",")+");";
  const originalDigest=JSON.parse(sql(digestQuery));
  const archive="/tmp/amimaper-cutover-fixture.dump",restoreDb="amimaper_restore_fixture";
  function backupTool(args,input){
   const p=spawnSync("docker",["exec","-i",ids[0],...args],{input,encoding:"utf8",timeout:30000,maxBuffer:2*1024*1024});
   if(p.status!==0)throw Error("Disposable backup/restore command failed: "+args[0]+" (exit "+String(p.status)+")");
   return p.stdout.trim();
  }
  assert.equal(fixtureAdmin("SELECT count(*) FROM pg_database WHERE datname='"+restoreDb+"';"),"0");
  try{
   backupTool(["sh","-c","umask 077; exec pg_dump -U supabase_admin -d postgres --format=custom --file="+archive+" "+tables.map(t=>"--table="+t).join(" ")]);
   fixtureAdmin("CREATE DATABASE "+restoreDb+";");
   backupTool(["psql","-U","supabase_admin","-d",restoreDb,"-X","-q","-v","ON_ERROR_STOP=1"],"CREATE SCHEMA amimaper_private;");
   // Restore table definitions and data, not application policies, functions
   // or managed schemas. This is intentionally a scoped data recovery drill.
   backupTool(["pg_restore","-U","supabase_admin","-d",restoreDb,"--exit-on-error","--no-owner","--no-privileges","--section=pre-data","--section=data",archive]);
   const recoveredDigest=JSON.parse(backupTool(["psql","-U","supabase_admin","-d",restoreDb,"-X","-q","-A","-t","-v","ON_ERROR_STOP=1"],digestQuery));
   assert.deepEqual(recoveredDigest,originalDigest,"Restored selected table data differs");
   assert.deepEqual(outbox(),paused,"Backup must not consume the pending event");
   assert.equal(snapshotExisting(),baseline,"Backup changed pre-existing records");
   console.log("PASS actual pg_dump/pg_restore selected application and outbox data in separate disposable database");
  }finally{
   fixtureAdmin("DROP DATABASE IF EXISTS "+restoreDb+";");
   backupTool(["rm","-f",archive]);
  }
  await require("./local-supabase-storage-backup-check.cjs").checkStorageBackup({api,service,admin,worker,expect});
  assert.deepEqual(outbox(),paused,"Storage restore must not consume the pending event");
  assert.equal(snapshotExisting(),baseline,"Storage backup changed existing records");
  // Restart only the named candidate job. Pending data must reconcile without
  // restoring old production rows or rewriting the source Storage object.
  const resumedJob=sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_schedule('5 seconds');");
  assert(resumedJob&&Array.from(resumedJob).every(c=>c>="0"&&c<="9"));
  try{
   const deadline=Date.now()+40000;
   while(outbox().state!=="done"&&Date.now()<deadline)await new Promise(r=>setTimeout(r,300));
   assert.equal(outbox().state,"done","Resumed cron must consume pending event");
   assert.equal(outbox().attempts,1);
   assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
   assert((await download(file)).equals(second),"Pause/resume must not rewrite source bytes");
   assert.equal(snapshotExisting(),baseline);
  }finally{
   assert.equal(sql("SELECT cron.unschedule("+resumedJob+"::bigint);"),"t");
  }
  console.log("PASS scheduler stop, pending-event preservation, restart recovery and source bytes unchanged");
  expect(await bucket.remove([file]));
  assert.equal(outbox().state,"pending");
  assert.equal(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_scheduler_tick();"),"1");
  await result(outbox().request,204);
  assert.equal(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_scheduler_tick();"),"0");
  assert.deepEqual(inventory(),[]);assert.equal(snapshotExisting(),baseline);
  sql("DELETE FROM vault.secrets WHERE name IN ('amimaper_storage_webhook_url','amimaper_storage_webhook_token');");
  console.log("PASS actual pg_cron scheduling, Vault configuration, idle suppression, API ACL and explicit unschedule");
  // Exercise the reusable server adapter via real HTTP and real REST, not the
  // in-process snapshot mock. Still isolated; no production listener.
  const existence=require("node:fs").readFileSync(require("node:path").join(__dirname,"storage-webhook-existence-candidate.sql"),"utf8").trimEnd();
  assert(existence.endsWith("ROLLBACK;"));
  sql("SET amimaper.reviewed_cutover='approved-isolated-test';\n"+existence.slice(0,-9)+"COMMIT;");
  // A newly installed RPC is not necessarily visible in the REST schema cache.
  // Confirm SQL privileges, then a positive service control, before testing denial.
  for(const role of ["anon","authenticated","authenticator","service_role"]){
   for(const signature of ["amimaper_webhook_object_exists(text)","amimaper_webhook_generation(text,text)"]){
    assert.equal(sql("SELECT has_function_privilege('"+role+"','public."+signature+"','EXECUTE');"),role==="service_role"?"t":"f");
   }
  }
  sql("NOTIFY pgrst, 'reload schema';");
  const cacheDeadline=Date.now()+12000;
  let ready;
  do{
   ready=await service.rpc("amimaper_webhook_object_exists",{p_name:file});
   if(!ready.error)break;
   const code=String(ready.error.code||"");
   if(code!=="PGRST202")break;
   await new Promise(r=>setTimeout(r,250));
  }while(Date.now()<cacheDeadline);
  console.log("Existence REST service control: "+(ready.error?String(ready.error.code||"unknown"):"ok"));
  assert.equal(ready.error,null);assert.equal(ready.data,false);
  for(const [role,client] of [["admin",admin],["worker",worker]]){
   const denied=await client.rpc("amimaper_webhook_object_exists",{p_name:file});
   console.log("Existence REST "+role+" denial: "+String(denied.error?.code||"none"));
   assert.equal(denied.error?.code,"42501");
  }
  const revisionArgs={p_file:file,p_revision:String(outbox().revision)};
  let fenceReady;
  do{
   fenceReady=await service.rpc("amimaper_webhook_generation",revisionArgs);
   if(!fenceReady.error||fenceReady.error.code!=="PGRST202")break;
   await new Promise(r=>setTimeout(r,250));
  }while(Date.now()<cacheDeadline);
  assert.equal(fenceReady.error,null);assert.equal(fenceReady.data,null);
  for(const client of [admin,worker])assert.equal((await client.rpc("amimaper_webhook_generation",revisionArgs)).error?.code,"42501");
  console.log("PASS existence and read-only generation RPC schema readiness and SQL/REST authorization");
  // Inject only the response for a single fixture download; all other calls
  // still use the real local REST/Storage services.
  let downloadFault=0;
  const fetchImpl=(url,options)=>{
   if(downloadFault&&url===api+"/storage/v1/object/authenticated/excels/"+encodeURIComponent(file))
    return Promise.resolve(new Response(JSON.stringify({code:downloadFault===404?"NoSuchKey":"InternalError"}),{status:downloadFault,headers:{"content-type":"application/json"}}));
   return fetch(url,options);
  };
  const adapterServer=http.createServer({requestTimeout:20000,headersTimeout:10000},require("./storage-webhook-server-candidate.cjs").createLocalWebhook({api,key:serviceKey,secret,fetchImpl}));
  await new Promise((resolve,reject)=>{adapterServer.once("error",reject);adapterServer.listen(0,host,resolve);});
  try{
   const endpoint="http://"+host+":"+adapterServer.address().port+"/storage-webhook";
   const post=(token,event)=>fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(event)});
   const denied=await post("invalid",insert);assert.equal(denied.status,401);
   const invalid=await post(secret,{schema:"public"});assert.equal(invalid.status,400);
   assert.equal((await post(secret,insert)).status,400,"Unversioned event must fail closed");
   const stagedEvent=await post(secret,{schema:"storage",table:"objects",type:"INSERT",record:{bucket_id:"excels",name:staged}});assert.equal(stagedEvent.status,400);
   const oversize=await post(secret,{padding:"x".repeat(17000)});assert.equal(oversize.status,413);
   const wrongMethod=await fetch(endpoint);assert.equal(wrongMethod.status,405);
   const wrongType=await fetch(endpoint,{method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"text/plain"},body:"{}"});assert.equal(wrongType.status,415);
   const adapterTick=()=>Number(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.storage_webhook_tick("+quote(endpoint)+","+quote(secret)+");"));
   expect(await bucket.upload(file,first,{contentType:mime,upsert:false}));
   const oldRevision=String(outbox().revision),firstGeneration=generation();
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"done");assert.deepEqual(inventory(),[{meter_id:"01001",lat:36,lng:127,no_coord:false}]);
   assert.equal(generation(),firstGeneration,"Webhook must not start a new generation");
   expect(await bucket.update(file,second,{contentType:mime,upsert:false}));
   assert.equal((await service.rpc("amimaper_webhook_object_exists",{p_name:file})).data,true);
   downloadFault=404;
   assert.equal(adapterTick(),1);await result(outbox().request,503);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"pending");assert.deepEqual(inventory(),[]);
   assert((await download(file)).equals(second),"Fault test must preserve source object");
   // An upstream 503 is also not a deletion. Bypass backoff time only in CI.
   sql("UPDATE amimaper_private.storage_webhook_outbox SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE data_file='webhook-fixture.xlsx';");
   downloadFault=503;
   assert.equal(adapterTick(),1);await result(outbox().request,503);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"pending");assert.equal(outbox().attempts,2);
   sql("UPDATE amimaper_private.storage_webhook_outbox SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE data_file='webhook-fixture.xlsx';");
   downloadFault=0;
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"done");assert.equal(outbox().attempts,3);
   console.log("PASS injected Storage 404/503 with real existence RPC, pending retry and third-attempt recovery");
   assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
   const wake=revision=>({schema:"storage",table:"objects",type:"UPDATE",record:{bucket_id:"excels",name:file},old_record:null,revision});
   const completed=outbox(),completedGeneration=generation(),completedRows=inventory();
   // A delayed previous revision or duplicate completed revision must not
   // perform even the failing download, or mutate the latest generation.
   downloadFault=503;
   assert.equal((await post(secret,wake(oldRevision))).status,204);
   assert.equal((await post(secret,wake(String(completed.revision)))).status,204);
   assert.deepEqual(outbox(),completed);assert.equal(generation(),completedGeneration);assert.deepEqual(inventory(),completedRows);
   downloadFault=0;
   // Hold a real older worker after both snapshots, just before its SQL
   // publication. A second instance processes the newer Storage mutation.
   // This simulates multi-instance delivery; no pg_net parallelism assumption.
   expect(await bucket.update(file,first,{contentType:mime,upsert:false}));
   const delayedRevision=String(outbox().revision);
   let entered,release;
   const started=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);
   let delayOnce=true;
   const delayedFetch=async(url,options)=>{
    if(delayOnce&&url===api+"/rest/v1/rpc/amimaper_publish_generation"){
     delayOnce=false;entered();await blocked;
     // Give the deferred request its own timeout after releasing the fixture.
     return fetch(url,{...options,signal:AbortSignal.timeout(10000)});
    }
    return fetch(url,options);
   };
   const delayedServer=http.createServer({requestTimeout:20000,headersTimeout:10000},require("./storage-webhook-server-candidate.cjs").createLocalWebhook({api,key:serviceKey,secret,fetchImpl:delayedFetch}));
   await new Promise((resolve,reject)=>{delayedServer.once("error",reject);delayedServer.listen(0,host,resolve);});
   let delayed;
   try{
    delayed=fetch("http://"+host+":"+delayedServer.address().port+"/storage-webhook",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+secret},body:JSON.stringify(wake(delayedRevision)),signal:AbortSignal.timeout(45000)});
    let timer;
    try{await Promise.race([started,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Delayed publication not reached")),10000);})]);}
    finally{clearTimeout(timer);}
    expect(await bucket.update(file,third,{contentType:mime,upsert:false}));
    const latestGeneration=generation();
    assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
    const newest=outbox();assert.equal(newest.state,"done");
    const latestRows=[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}];
    assert.deepEqual(inventory(),latestRows);
    release();assert.equal((await delayed).status,503,"Older in-flight publication must be denied");
    assert.equal(generation(),latestGeneration);assert.deepEqual(inventory(),latestRows);assert.deepEqual(outbox(),newest);
    assert((await download(file)).equals(third));assert.equal(snapshotExisting(),baseline);
    console.log("PASS real delayed and duplicate webhook no-op, concurrent stale publication denial and latest inventory preservation");
   }finally{release();if(delayed)await delayed.catch(()=>{});delayedServer.closeAllConnections();await new Promise(resolve=>delayedServer.close(resolve));}
   expect(await bucket.remove([file]));
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.deepEqual(inventory(),[]);assert.equal(snapshotExisting(),baseline);
   console.log("PASS reusable webhook HTTP server, real service REST existence and Storage adapter, auth and deletion preservation");
   // Real scheduler exhaustion and explicit owner recovery, without source
   // rewrite or historical event replay. Two scenarios: failed download and
   // successful publication whose acknowledgement was lost.
   for(const role of ["anon","authenticated","authenticator","service_role"]){
    assert.equal(sql("SELECT has_function_privilege('"+role+"','amimaper_private.recover_storage_webhook(text,bigint,uuid)','EXECUTE') OR has_table_privilege('"+role+"','amimaper_private.storage_webhook_recoveries','SELECT');"),"f");
   }
   const retryNow=()=>sql("UPDATE amimaper_private.storage_webhook_outbox SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE data_file='webhook-fixture.xlsx';");
   const recover=(revision,op)=>Number(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.recover_storage_webhook("+quote(file)+","+revision+"::bigint,"+quote(op)+"::uuid);"));
   const rejectRecover=(revision,op)=>sql("SET amimaper.reviewed_cutover='approved-isolated-test'; DO $fixture$ BEGIN PERFORM amimaper_private.recover_storage_webhook("+quote(file)+","+revision+"::bigint,"+quote(op)+"::uuid); RAISE EXCEPTION 'Unexpected recovery'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END $fixture$;");
   const {randomUUID}=require("node:crypto");
   expect(await bucket.upload(file,second,{contentType:mime,upsert:false}));
   const failedRevision=outbox().revision,failedGeneration=generation(),op=randomUUID();
   rejectRecover(failedRevision,op); // pending is not recoverable
   downloadFault=503;
   for(let attempt=1;attempt<=3;attempt++){
    if(attempt>1)retryNow();
    assert.equal(adapterTick(),1);assert.equal(outbox().attempts,attempt);
    await result(outbox().request,503);assert.equal(adapterTick(),0);
    assert.equal(outbox().state,attempt===3?"exhausted":"pending");
   }
   assert.equal(adapterTick(),0);assert.deepEqual(inventory(),[]);
   const exhausted=outbox();
   assert.equal((await post(secret,wake(String(failedRevision)))).status,204);
   assert.deepEqual(outbox(),exhausted);assert.equal(generation(),failedGeneration);
   rejectRecover(failedRevision-1,randomUUID());
   assert.equal(recover(failedRevision,op),failedRevision+1);
   assert.equal(generation(),failedGeneration+1);assert.equal(outbox().attempts,0);assert.equal(outbox().state,"pending");
   assert.equal((await post(secret,wake(String(failedRevision)))).status,204);
   assert.deepEqual(inventory(),[]);
   rejectRecover(failedRevision,op);
   downloadFault=0;
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"done");
   assert.deepEqual(inventory(),[{meter_id:"01002",lat:36.2,lng:127.2,no_coord:false}]);
   assert((await download(file)).equals(second));assert.equal(snapshotExisting(),baseline);
   console.log("PASS real HTTP three-attempt exhaustion, owner recovery, obsolete replay denial and current source preservation");
   // All three HTTP deliveries succeed but responses are lost before the
   // scheduler reads them. Simulate loss by deleting only synthetic responses
   // from the disposable pg_net response table and expiring the deadlines.
   expect(await bucket.update(file,third,{contentType:mime,upsert:false}));
   const lostRev=outbox().revision,lostGen=generation(),lostRows=[{meter_id:"01003",lat:36.3,lng:127.3,no_coord:false}];
   for(let attempt=1;attempt<=3;attempt++){
    if(attempt>1)retryNow();
    assert.equal(adapterTick(),1);const sent=outbox();assert.equal(sent.attempts,attempt);
    await result(sent.request,204);assert.deepEqual(inventory(),lostRows);
    sql("DELETE FROM net._http_response WHERE id="+sent.request+"; UPDATE amimaper_private.storage_webhook_outbox SET response_deadline=clock_timestamp()-interval '1 second' WHERE data_file='webhook-fixture.xlsx';");
    assert.equal(adapterTick(),0);assert.equal(outbox().state,attempt===3?"exhausted":"pending");
   }
   assert.equal(recover(lostRev,randomUUID()),lostRev+1);
   assert.equal(generation(),lostGen+1);assert.deepEqual(inventory(),lostRows,"Recovery must retain already-published valid inventory");
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.equal(outbox().state,"done");assert.deepEqual(inventory(),lostRows);
   assert.equal(sql("SELECT count(*) FROM amimaper_private.storage_webhook_recoveries WHERE data_file='webhook-fixture.xlsx';"),"2");
   assert((await download(file)).equals(third));assert.equal(snapshotExisting(),baseline);
   console.log("PASS real lost acknowledgements, exhausted recovery preserves published inventory and source bytes");
   expect(await bucket.remove([file]));
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.deepEqual(inventory(),[]);assert.equal(snapshotExisting(),baseline);
   // Measure the complete worker path with real HTTP, Storage, two snapshots
   // and atomic SQL publication. Synthetic rows only, not production data.
   const n=10000,largeRows=[["계기번호","주소","lat","lng"]],largeCache={};
   for(let i=1;i<=n;i++){
    const address="가상 성능검증동 "+i+"-5";
    largeRows.push([String(i).padStart(11,"0"),address,36,127]);
    largeCache[address]={lat:37,lng:128};
   }
   const largeBook=XLSX.utils.book_new();
   XLSX.utils.book_append_sheet(largeBook,XLSX.utils.aoa_to_sheet(largeRows),"fixture");
   const largeBytes=XLSX.write(largeBook,{type:"buffer",bookType:"xlsx"});
   const cacheBytes=Buffer.from(JSON.stringify(largeCache));
   expect(await bucket.upload(file,largeBytes,{contentType:mime,upsert:false}));
   expect(await bucket.upload(cacheName,cacheBytes,{contentType:"application/json",upsert:false}));
   const perf=require("node:perf_hooks").performance;
   const rssBefore=process.memoryUsage().rss,maxBefore=process.resourceUsage().maxRSS,start=perf.now();
   assert.equal(adapterTick(),1);
   await result(outbox().request,204);
   const elapsed=perf.now()-start;
   assert.equal(adapterTick(),0);assert.equal(outbox().state,"done");
   const counts=JSON.parse(sql("SELECT jsonb_build_object('total',count(*),'matched',count(*) FILTER(WHERE NOT no_coord AND lat=37 AND lng=128 AND meter_id= lpad(split_part(split_part(address,' ',3),'-',1),11,'0'))) FROM amimaper_private.meter_inventory WHERE data_file='webhook-fixture.xlsx';"));
   assert.deepEqual(counts,{total:n,matched:n});
   assert.equal(snapshotExisting(),baseline,"Large webhook changed unrelated data");
   console.log("PASS full webhook performance "+JSON.stringify({rows:n,workbookBytes:largeBytes.length,cacheBytes:cacheBytes.length,elapsedMs:Math.round(elapsed),rssBeforeMiB:Math.round(rssBefore/1048576),rssAfterMiB:Math.round(process.memoryUsage().rss/1048576),processHighWaterBeforeMiB:Math.round(maxBefore/1024),processHighWaterAfterMiB:Math.round(process.resourceUsage().maxRSS/1024),httpTimeoutMs:15000}));
   expect(await bucket.remove([file,cacheName]));
   assert.equal(adapterTick(),1);await result(outbox().request,204);assert.equal(adapterTick(),0);
   assert.deepEqual(inventory(),[]);assert.equal(snapshotExisting(),baseline);

  }finally{adapterServer.closeAllConnections();await new Promise(resolve=>adapterServer.close(resolve));}
  sql("DROP TRIGGER amimaper_storage_webhook_enqueue ON storage.objects;");
  console.log("PASS reusable Storage outbox capture, coalescing, private ACL, backoff, pg_net recovery, deletion and preservation");

 }catch(e){
  // Report the assertion source location only; never print SQL, secrets or payloads.
  const location=String(e.stack||"").split("\n").find(line=>line.includes("local-supabase-storage-event-check.cjs:"));
  if(location)console.error("Storage fixture failure location: "+location.trim());
  throw e;
 }finally{
  try{sql("DROP TRIGGER IF EXISTS fixture_send_http ON amimaper_private.fixture_storage_events; DROP FUNCTION IF EXISTS amimaper_private.fixture_send_http();");}
  finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }

}
module.exports={checkLocalStorageEvents};
