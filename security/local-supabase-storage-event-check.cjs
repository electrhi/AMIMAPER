// Real Storage API and database-trigger event capture, disposable stack only.
// The event is relayed explicitly into the existing handler, not via pg_net.
// No live HTTP webhook installation or production objects are involved.
const assert=require("node:assert/strict");
const {randomBytes}=require("node:crypto");
const XLSX=require("xlsx");
const {createHandler,eventFiles}=require("./storage-event-candidate.cjs");
async function checkLocalStorageEvents({api,service,admin,worker,sql,expect}){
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
 const handle=createHandler({secret,snapshot,rpc});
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
}
module.exports={checkLocalStorageEvents};
