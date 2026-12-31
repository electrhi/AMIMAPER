// Real local Realtime regression; no hosted project, synthetic data only.
// The app subscribes to INSERT and UPDATE on meters for its assigned file.
// Test server authorization even when another client removes that filter.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function checkLocalRealtime({api,anon,service,admin,worker,sql,password,file,expect,options}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 assert.equal(file,"integration.xlsx");
 assert.equal(sql("SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='meters';"),"1");
 assert.equal(sql("SELECT has_table_privilege('authenticated','public.meters','SELECT') AND NOT has_table_privilege('anon','public.meters','SELECT');"),"t");
 assert.equal(sql("SELECT pubinsert AND pubupdate AND NOT pubdelete AND NOT pubtruncate FROM pg_publication WHERE pubname='supabase_realtime';"),"t");
 const clients=[],watches=[];
 const makeClient=()=>{const c=createClient(api,anon,options);clients.push(c);return c;};
 const peer=makeClient(),outsider=makeClient();
 const serviceWatchClient=service;
 async function fixture(client,id,email,assigned){
  const u=expect(await service.auth.admin.createUser({email,password,email_confirm:true})).user;
  assert(/^[0-9a-f-]{36}$/.test(u.id));
  // All identifiers other than the checked UUID are fixed synthetic literals.
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES('"+id+"','"+assigned+"','모뎀작업자',false,'OFF','unchanged-fixture'); INSERT INTO amimaper_private.auth_links VALUES('"+u.id+"','"+id+"');");
  expect(await client.auth.signInWithPassword({email,password}));
  const profile=expect(await client.rpc("amimaper_auth_profile"))[0];
  assert.equal(profile.id,id);assert.equal(profile.data_file,assigned);
 }
 async function setUserRealtimeAuth(client){
  const session=expect(await client.auth.getSession()).session;
  assert(session?.access_token);
  await client.realtime.setAuth(session.access_token);
 }
 function watch(client,filter,label,deleteProbe=false){
  const events=[],system=[],channel=client.channel("fixture-"+label+"-"+randomUUID());
  channel.on("system",{},payload=>{system.push({status:String(payload?.status||"").slice(0,30),extension:String(payload?.extension||"").slice(0,30)});});
  const config={schema:"public",table:"meters",...(filter?{filter}:{})};
  for(const event of deleteProbe?["INSERT","UPDATE","DELETE"]:["INSERT","UPDATE"])channel.on("postgres_changes",{event,...config},payload=>{
   events.push({event:payload.eventType,file:payload.new?.data_file,id:payload.new?.meter_id,status:payload.new?.status});
  });
  const ready=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error("Realtime subscription timeout: "+label)),15000);
   channel.subscribe(status=>{
    if(status==="SUBSCRIBED"){clearTimeout(timer);resolve();}
    else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED"){clearTimeout(timer);reject(Error("Realtime subscription failed: "+label+" "+status));}
   });
  });
  const result={client,channel,events,system,ready,label};watches.push(result);return result;
 }
 async function seen(w,fileName,id,status,event){
  const end=Date.now()+15000;
  while(Date.now()<end){
   if(w.events.some(e=>e.file===fileName&&e.id===id&&e.status===status&&e.event===event))return;
   await sleep(50);
  }
  // Only counts and booleans: do not log JWT claims, addresses or row contents.
  console.log("Realtime event diagnostics "+JSON.stringify(watches.map(x=>({label:x.label,received:x.events.length,system:x.system.slice(-4)}))));
  try{
   console.log("Realtime publication/slot counts "+sql("SELECT jsonb_build_object('published',(SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='meters'),'active_logical_slots',(SELECT count(*) FROM pg_replication_slots WHERE slot_type='logical' AND active),'subscriptions',(SELECT count(*) FROM realtime.subscription WHERE entity='public.meters'::regclass),'authenticated_subscriptions',(SELECT count(*) FROM realtime.subscription WHERE entity='public.meters'::regclass AND claims->>'role'='authenticated'),'session_claim_subscriptions',(SELECT count(*) FROM realtime.subscription WHERE entity='public.meters'::regclass AND claims ? 'session_id'));"));
  }catch{console.log("Realtime catalog diagnostic unavailable");}
  throw Error("Expected Realtime event missing: "+w.label+" "+event);
 }
 function denied(w,fileName){assert(!w.events.some(e=>e.file===fileName),"Cross-scope Realtime event: "+w.label);}
 function clear(...items){for(const w of items)w.events.length=0;}
 async function save(client,id,address,status){
  assert.deepEqual(expect(await client.rpc("amimaper_save_status",{p_file:file,p_rows:[{meter_id:id,address,lat:36,lng:127}],p_status:status,p_no_coord:false})),[{meter_id:id}]);
 }
 async function control(id){
  // Independent old-file fixture event, never edit the pre-existing 99999 record.
  sql("INSERT INTO public.meters(data_file,meter_id,address,status,user_id,lat,lng,updated_at) VALUES('old.xlsx','"+id+"','가상 실시간 대조','완료','fixture-outsider',36,127,now());");
 }
 try{
  await fixture(peer,"fixture-peer","fixture-peer@example.com",file);
  await fixture(outsider,"fixture-outsider","fixture-outsider@example.com","old.xlsx");
  await Promise.all([setUserRealtimeAuth(worker),setUserRealtimeAuth(peer),setUserRealtimeAuth(outsider)]);
  const filter="data_file=eq."+file;
  const own=watch(worker,filter,"worker"),same=watch(peer,filter,"peer"),broad=watch(outsider,null,"outsider-unfiltered"),foreign=watch(outsider,filter,"outsider-forged-filter"),serviceWatch=watch(serviceWatchClient,null,"trusted-service"),ownUnfiltered=watch(worker,null,"worker-unfiltered");
  await Promise.all(watches.map(w=>w.ready));
  // A subscription join is not proof that the replication consumer is ready.
  // Use distinct harmless old-file control INSERTs, not retries of status writes.
  // Keep the same sockets for all subsequent assertions.
  let warmed=false;
  for(let i=0;i<3&&!warmed;i++){
   const controlId="RT-WARMUP-"+i;
   await control(controlId);
   const deadline=Date.now()+5000;
   while(Date.now()<deadline){
    if(serviceWatch.events.some(e=>e.id===controlId&&e.event==="INSERT")&&broad.events.some(e=>e.id===controlId&&e.event==="INSERT")){warmed=true;break;}
    await sleep(100);
   }
  }
  assert(warmed,"Realtime startup control was not delivered to trusted and authorized subscribers");
  denied(own,"old.xlsx");denied(same,"old.xlsx");denied(ownUnfiltered,"old.xlsx");
  clear(...watches);
  console.log("PASS real Realtime startup and authorized old-file control");
  await save(worker,"00003","가상 2","완료");
  assert.equal(expect(await worker.from("meters").select("status").eq("data_file",file).eq("meter_id","00003").single()).status,"완료");
  await seen(serviceWatch,file,"00003","완료","INSERT");
  await seen(ownUnfiltered,file,"00003","완료","INSERT");
  await Promise.all([seen(own,file,"00003","완료","INSERT"),seen(same,file,"00003","완료","INSERT")]);
  await save(peer,"00003","가상 2","불가");
  await Promise.all([seen(own,file,"00003","불가","UPDATE"),seen(same,file,"00003","불가","UPDATE")]);
  await control("RT-CONTROL-1");await seen(broad,"old.xlsx","RT-CONTROL-1","완료","INSERT");await sleep(1000);
  denied(broad,file);denied(foreign,file);
  assert(!own.events.some(e=>e.file==="old.xlsx")&&!same.events.some(e=>e.file==="old.xlsx"));
  console.log("PASS real Realtime same-file INSERT/UPDATE and cross-file denial even without client filter");
  // Keep the peer socket subscribed: RLS must re-evaluate live assignment.
  clear(own,same,broad,foreign);
  assert.equal(expect(await admin.rpc("amimaper_admin_assign_file",{p_target:"fixture-peer",p_expected:file,p_file:""})),"");
  assert.equal(expect(await peer.rpc("amimaper_auth_profile"))[0].data_file,"");
  await save(worker,"00005","가상 4","완료");
  await seen(own,file,"00005","완료","INSERT");await control("RT-CONTROL-2");await seen(broad,"old.xlsx","RT-CONTROL-2","완료","INSERT");await sleep(1000);
  denied(same,file);denied(broad,file);denied(foreign,file);
  assert.equal(expect(await admin.rpc("amimaper_admin_assign_file",{p_target:"fixture-peer",p_expected:"",p_file:file})),file);
  clear(own,same,broad,foreign);
  await save(worker,"00005","가상 4","불가");
  await Promise.all([seen(own,file,"00005","불가","UPDATE"),seen(same,file,"00005","불가","UPDATE")]);
  console.log("PASS real Realtime open-channel assignment removal and explicit reassignment");
  // Subscribe to DELETE deliberately, including a trusted service subscriber.
  // Verify a synthetic deletion commits but no DELETE payload is published,
  // followed by a positive INSERT on both of the same subscriptions.
  const deleteService=watch(serviceWatchClient,null,"delete-probe-service",true);
  const deleteOutsider=watch(outsider,null,"delete-probe-outsider",true);
  await Promise.all([deleteService.ready,deleteOutsider.ready]);
  await control("RT-DELETE-PROBE");
  await Promise.all([seen(deleteService,"old.xlsx","RT-DELETE-PROBE","완료","INSERT"),seen(deleteOutsider,"old.xlsx","RT-DELETE-PROBE","완료","INSERT")]);
  clear(deleteService,deleteOutsider);
  sql("DELETE FROM public.meters WHERE data_file='old.xlsx' AND meter_id='RT-DELETE-PROBE';");
  assert.equal(sql("SELECT count(*) FROM public.meters WHERE data_file='old.xlsx' AND meter_id='RT-DELETE-PROBE';"),"0");
  await control("RT-DELETE-BARRIER");
  await Promise.all([seen(deleteService,"old.xlsx","RT-DELETE-BARRIER","완료","INSERT"),seen(deleteOutsider,"old.xlsx","RT-DELETE-BARRIER","완료","INSERT")]);
  await sleep(1000);
  assert(!deleteService.events.some(e=>e.event==="DELETE"),"DELETE published to trusted service");
  assert(!deleteOutsider.events.some(e=>e.event==="DELETE"),"DELETE published to client");
  console.log("PASS publication suppresses DELETE with real deletion and positive INSERT controls");
  // A separate socket retains the old access token after actual global sign-out.
  // This proves server-side session denial rather than just client cleanup.
  const oldSession=expect(await worker.auth.getSession()).session;
  assert(oldSession?.access_token);
  const stale=createClient(api,anon,{...options,accessToken:async()=>oldSession.access_token});clients.push(stale);
  await stale.realtime.setAuth(oldSession.access_token);
  const staleWatch=watch(stale,filter,"retained-token");
  await staleWatch.ready;
  await save(peer,"00007","가상 6","완료");
  await Promise.all([seen(same,file,"00007","완료","INSERT"),seen(staleWatch,file,"00007","완료","INSERT")]);
  clear(same,staleWatch,broad,foreign);
  expect(await worker.auth.signOut({scope:"global"}));
  await save(peer,"00007","가상 6","불가");
  await seen(same,file,"00007","불가","UPDATE");
  await control("RT-CONTROL-3");await seen(broad,"old.xlsx","RT-CONTROL-3","완료","INSERT");await sleep(1000);
  denied(staleWatch,file);denied(broad,file);denied(foreign,file);
  assert.equal(sql("SELECT status FROM public.meters WHERE data_file='old.xlsx' AND meter_id='99999';"),"완료");
  console.log("PASS real Realtime retained-token socket denied after session revocation");
  return oldSession;
 }finally{
  await Promise.allSettled(watches.map(w=>w.client.removeChannel(w.channel)));
  for(const c of clients)c.realtime.disconnect();
  worker.realtime.disconnect();
  serviceWatchClient.realtime.disconnect();
 }
}
module.exports={checkLocalRealtime};
