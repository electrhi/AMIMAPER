// Fresh local Supabase stack integration. Never link to a hosted project.
const assert=require("node:assert/strict");
const {spawnSync}=require("node:child_process");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {randomUUID,randomBytes,createHmac}=require("node:crypto");
const XLSX=require("xlsx");
const {createClient}=require("@supabase/supabase-js");
const {createLocalAdapters,runOneLocalStep}=require("./admin-upload-local-runner.cjs");
const {checkLocalRealtime}=require("./local-supabase-realtime-check.cjs");
const {checkLegacyRpc}=require("./local-supabase-legacy-rpc-check.cjs");
const {checkLocalStorageEvents}=require("./local-supabase-storage-event-check.cjs");
const mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const dir=__dirname;
let phase="configuration";
function expect(r){if(r.error)throw Error("Local API failed at "+phase+" ("+String(r.error.code||r.error.status||"unknown")+")");return r.data;}
function totp(secret){
 const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let bits=0,value=0;const out=[];
 for(const c of secret.toUpperCase().replace(/=+$/,"")){const n=alphabet.indexOf(c);assert(n>=0);value=(value<<5)|n;bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8;}}
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const digest=createHmac("sha1",Buffer.from(out)).update(counter).digest(),i=digest.at(-1)&15;
 return String((digest.readUInt32BE(i)&0x7fffffff)%1000000).padStart(6,"0");
}
function sqlLiteral(v){return "'"+String(v).replace(/'/g,"''")+"'";}
function workbook(rows){
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),"fixture");
 return XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
}
async function main(){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 const cfg=JSON.parse(readFileSync(process.argv[2],"utf8"));
 const api=new URL(cfg.API_URL),db=new URL(cfg.DB_URL);
 assert.equal(api.origin,"http://127.0.0.1:54321");assert.equal(api.pathname,"/");
 assert.equal(db.hostname,"127.0.0.1");assert.equal(db.port,"54322");assert.equal(db.pathname,"/postgres");
 assert(!db.search&&!db.hash&&!api.search&&!api.hash);
 assert(cfg.ANON_KEY&&cfg.SERVICE_ROLE_KEY&&cfg.ANON_KEY!==cfg.SERVICE_ROLE_KEY);
 const env={...process.env,PGHOST:"127.0.0.1",PGPORT:"54322",PGDATABASE:"postgres",PGUSER:decodeURIComponent(db.username),PGPASSWORD:decodeURIComponent(db.password),PGSSLMODE:"disable",PGOPTIONS:""};
 function sql(input){
  const x=spawnSync("psql",["-X","-q","-A","-t","-v","ON_ERROR_STOP=1"],{env,input,encoding:"utf8",maxBuffer:8*1024*1024});
  if(x.status!==0){console.error("SQL fixture failed at "+phase+"; "+String(x.stderr||"").split("\n").filter(l=>l.includes("ERROR:")).slice(0,2).join(" "));throw Error("Local SQL failed");}
  return x.stdout.trim();
 }
 const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
 const service=createClient(api.origin,cfg.SERVICE_ROLE_KEY,options),admin=createClient(api.origin,cfg.ANON_KEY,options),worker=createClient(api.origin,cfg.ANON_KEY,options);
 phase="fresh application schema";
 assert.equal(sql("SELECT to_regclass('public.users') IS NULL AND to_regclass('amimaper_private.upload_stages') IS NULL;"),"t");
 sql(readFileSync(join(dir,"local-supabase-upload-fixture.sql"),"utf8"));
 phase="existing status hotfix migration";
 sql(readFileSync(join(dir,"status-index-migration.sql"),"utf8"));
 // Apply unchanged review candidates, only here on a freshly booted local stack.
 const candidates=["work-rpc","rls-storage","storage-invalidation","auth-profile","admin-assignment","admin-profile-edit","session-guard","password-reset","password-reset-endpoint","auth-provision","auth-admin-bootstrap","auth-admin-enrollment","auth-first-login","auth-admin-mfa","credential-handoff-journal","admin-upload-stage","admin-upload-validation","admin-upload-output","admin-upload-batch","admin-upload-finalize","admin-upload-register","admin-upload-pipeline","admin-upload-dispatch","realtime-publication"];
 for(const name of candidates){
  phase="candidate "+name;
  const source=readFileSync(join(dir,name+"-candidate.sql"),"utf8").trimEnd();
  assert(source.endsWith("ROLLBACK;"));
  sql("SET amimaper.reviewed_cutover='approved-isolated-test';\n"+source.slice(0,-9)+"COMMIT;");
 }
 phase="narrow local grants";
 sql("GRANT EXECUTE ON FUNCTION public.amimaper_admin_locations(),public.amimaper_admin_assign_file(text,text,text),public.amimaper_save_status(text,jsonb,text,boolean),public.amimaper_reserve_upload_stage(uuid,text,bigint),public.amimaper_confirm_upload_stage(uuid),public.amimaper_upload_batch_progress(uuid) TO authenticated;");
 // Explicit allowlist mirrors the actual runner's trusted RPC set, no blanket grants.
 const names=["amimaper_begin_upload_dispatch","amimaper_finish_upload_dispatch","amimaper_upload_next_step","amimaper_claim_upload_validation","amimaper_finish_upload_validation","amimaper_claim_upload_preparation","amimaper_init_upload_batches","amimaper_claim_upload_batch","amimaper_finish_upload_batch","amimaper_claim_upload_finalization","amimaper_read_upload_batch_results","amimaper_finish_upload_finalization","amimaper_claim_upload_registration","amimaper_upload_registration_generation","amimaper_finish_upload_registration","amimaper_fail_upload_registration"];
 const signatures=sql("SELECT oid::regprocedure::text FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ("+names.map(sqlLiteral).join(",")+") ORDER BY proname;").split("\n");
 assert.equal(signatures.length,names.length);
 sql("GRANT EXECUTE ON FUNCTION "+signatures.join(",")+" TO service_role; NOTIFY pgrst, 'reload schema';");
 phase="actual first administrator bootstrap";
 await require("./local-supabase-admin-bootstrap-check.cjs").checkAdminBootstrap({api:api.origin,anonKey:cfg.ANON_KEY,service,sql,expect,options,totp});
 phase="actual local Auth users";
 const password=randomBytes(24).toString("hex");
 const a=expect(await service.auth.admin.createUser({email:"fixture-admin@example.com",password,email_confirm:true})).user;
 const b=expect(await service.auth.admin.createUser({email:"fixture-worker@example.com",password,email_confirm:true})).user;
 assert(/^[0-9a-f-]{36}$/.test(a.id)&&/^[0-9a-f-]{36}$/.test(b.id));
 sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES('fixture-admin','','관리자',false,'OFF','unchanged-fixture'),('fixture-worker','old.xlsx','모뎀작업자',false,'OFF','unchanged-fixture'); INSERT INTO amimaper_private.auth_links VALUES("+sqlLiteral(a.id)+",'fixture-admin'),("+sqlLiteral(b.id)+",'fixture-worker');");
 expect(await admin.auth.signInWithPassword({email:"fixture-admin@example.com",password}));
 expect(await worker.auth.signInWithPassword({email:"fixture-worker@example.com",password}));
 phase="actual private Storage seed";
 expect(await service.storage.createBucket("excels",{public:false,fileSizeLimit:52428800}));
 const old=workbook([["계기번호","주소","lat","lng"],["99999","가상 기존",36,127]]);
 expect(await service.storage.from("excels").upload("old.xlsx",old,{upsert:false,contentType:mime}));
 expect(await service.storage.from("excels").upload("geoCache_old.xlsx.json",Buffer.from("{}"),{upsert:false,contentType:"application/json"}));
 sql("INSERT INTO public.excel_files(id,file_name,status) VALUES(gen_random_uuid(),'old.xlsx','ready'); INSERT INTO public.meters VALUES('old.xlsx','99999','가상 기존','완료','fixture-worker',36,127,now()); INSERT INTO public.custom_markers VALUES(gen_random_uuid(),'old.xlsx',36,127,'가상 기존','fixture-worker',now());");
 console.log("PASS real local stack, candidate SQL, Auth login and private Storage seed");
 phase="actual existing-ID Auth compatibility";
 await require("./local-supabase-auth-id-check.cjs").checkAuthId({api:api.origin,anonKey:cfg.ANON_KEY,service,sql,expect,options});
 phase="actual MFA and staging";
 const op=randomUUID(),name="integration.xlsx",prefix="incoming/secure/"+op,path=prefix+".xlsx";
 const rows=[["계기번호","주소","모뎀MAC"],...Array.from({length:371},(_,i)=>[String(i+1).padStart(5,"0"),"가상 "+i,"001122334455"])];
 const bytes=workbook(rows),payload={p_operation:op,p_file:name,p_bytes:bytes.length};
 assert.equal(expect(await admin.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal1");
 const afterMfa=await require("./local-supabase-admin-mfa-check.cjs").checkAdminMfaRead({api:api.origin,anonKey:cfg.ANON_KEY,admin,worker,service,sql,expect,options,old,stagePayload:payload});
 assert.equal(expect(await worker.rpc("amimaper_auth_profile"))[0].id,"fixture-worker");
 assert.equal((await admin.rpc("amimaper_reserve_upload_stage",payload)).error?.code,"42501","aal1 denial must be authorization, not a missing RPC");
 assert.equal((await worker.rpc("amimaper_reserve_upload_stage",payload)).error?.code,"42501","worker denial must be authorization");
 const enrolled=expect(await admin.auth.mfa.enroll({factorType:"totp",friendlyName:"isolated-test"}));
 // Avoid a TOTP boundary during enrollment verification.
 if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
 expect(await admin.auth.mfa.challengeAndVerify({factorId:enrolled.id,code:totp(enrolled.totp.secret)}));
 assert.equal(expect(await admin.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal2");
 console.log("PASS real TOTP enrollment, verification, aal1 and worker authorization denial");
 await afterMfa();
 phase="actual public-to-private Storage transition";
 const anonymous=createClient(api.origin,cfg.ANON_KEY,options);
 await require("./local-supabase-storage-privacy-check.cjs").checkPrivacyTransition({api:api.origin,service,anon:anonymous,admin,worker,sql,expect,old,mime});
 phase="actual trusted account provisioning";
 await require("./local-supabase-auth-provision-check.cjs").checkProvision({api:api.origin,anonKey:cfg.ANON_KEY,service,admin,worker,sql,expect,options});
 phase="actual additional administrator enrollment";
 await require("./local-supabase-additional-admin-check.cjs").checkAdditionalAdmin({api:api.origin,anonKey:cfg.ANON_KEY,service,admin,worker,sql,expect,options,totp});
 phase="actual real browser Auth and first-login HTTP";
 await require("./local-supabase-real-browser-check.cjs").checkRealBrowser({api:api.origin,anonKey:cfg.ANON_KEY,service,admin,sql,expect,options,totp});
 phase="actual scoped Storage staging";
 const {stageAdminWorkbook,readAdminUploadProgress}=await import("../src/admin-upload-preview.js");
 assert((await admin.storage.from("excels").upload("forbidden.xlsx",bytes,{upsert:false,contentType:mime})).error);
 const staged=await stageAdminWorkbook(admin,null,new File([bytes],name,{type:mime}),op);
 assert.equal(staged.path,path);
 assert((await worker.storage.from("excels").download(path)).error);
 assert.equal((await admin.rpc("amimaper_upload_next_step",{p_operation:op})).error?.code,"42501");
 console.log("PASS real scoped Storage staging and browser service-RPC denial");
 const snapshot=()=>sql("SELECT jsonb_build_object('users',(SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM public.users u),'meters',(SELECT jsonb_agg(to_jsonb(m) ORDER BY data_file,meter_id,address) FROM public.meters m),'markers',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.custom_markers c),'old_metadata',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.excel_files e WHERE file_name='old.xlsx'),'old_objects',(SELECT jsonb_agg(to_jsonb(o) ORDER BY name) FROM storage.objects o WHERE bucket_id='excels' AND name IN ('old.xlsx','geoCache_old.xlsx.json')));");
 // Storage reads can touch last_accessed_at; compare stable old object bytes separately.
 const baseline=JSON.parse(snapshot());delete baseline.old_objects;
 phase="real REST and Storage pipeline";
 const adapters=createLocalAdapters({AMIMAPER_LOCAL_UPLOAD_ENABLED:"true",AMIMAPER_LOCAL_SUPABASE_URL:api.origin,AMIMAPER_LOCAL_SERVICE_ROLE_KEY:cfg.SERVICE_ROLE_KEY},op);
 let count=0,hidden=false;
 adapters.lookup=async address=>{assert(/^가상 \d+$/.test(address));count++;return Number(address.split(" ")[1])%2?null:{lat:"36",lng:"127",building_name:"가상 건물"};};
 const write=adapters.createObject;
 adapters.createObject=async(bucket,p,data,opts)=>{
  const result=await write(bucket,p,data,opts);
  if(p===name){assert((await admin.storage.from("excels").download(name)).error,"pending root readable");assert((await admin.rpc("amimaper_admin_assign_file",{p_target:"fixture-worker",p_expected:"old.xlsx",p_file:name})).error);hidden=true;}
  return result;
 };
 const run=()=>runOneLocalStep(adapters,op);
 assert.equal((await run()).status,"validated");assert.equal((await run()).status,"initialized");
 for(let i=0;i<11;i++){
  const step=await run();assert.equal(step.processed,Math.min((i+1)*35,371));assert.equal(step.total,371);
  const progress=await readAdminUploadProgress(admin,null,op);assert.equal(progress.processed,step.processed);
 }
 assert.equal(count,371);console.log("PASS real REST 371-address durable batches and progress");
 phase="actual private pair finalization";assert.equal((await run()).status,"prepared");
 assert((await worker.storage.from("excels").download(prefix+"/prepared.xlsx")).error);
 phase="actual root pair registration";assert.deepEqual(await run(),{operationId:op,status:"registered",fileName:name});assert(hidden);
 assert.equal((await run()).status,"registered");assert.equal(count,371);
 phase="existing data and actual file parity";
 const after=JSON.parse(snapshot());delete after.old_objects;assert.deepEqual(after,baseline);
 const download=async(client,p)=>Buffer.from(await expect(await client.storage.from("excels").download(p)).arrayBuffer());
 assert((await download(service,"old.xlsx")).equals(old));
 assert.equal((await download(service,"geoCache_old.xlsx.json")).toString(),"{}");
 assert((await download(admin,name)).equals(await download(service,prefix+"/prepared.xlsx")));
 const output=await download(admin,name),out=XLSX.read(output,{type:"buffer"}),data=XLSX.utils.sheet_to_json(out.Sheets[out.SheetNames[0]],{defval:""});
 assert.equal(data.length,371);assert.equal(data.filter(row=>row.lat==="").length,185);assert(data.every(row=>row["모뎀MAC"]==="001122334455"));
 assert((await worker.storage.from("excels").download(name)).error);
 const list=expect(await admin.storage.from("excels").list());assert(list.some(o=>o.name===name));
 assert.equal(expect(await admin.from("excel_files").select("file_name,status").eq("file_name",name).single()).status,"ready");
 phase="explicit assignment and real status save";
 assert.equal(expect(await admin.rpc("amimaper_admin_assign_file",{p_target:"fixture-worker",p_expected:"old.xlsx",p_file:name})),name);
 assert((await download(worker,name)).equals(output));
 assert((await worker.storage.from("excels").download("old.xlsx")).error);
 assert((await worker.storage.from("excels").download("geoCache_old.xlsx.json")).error);
 assert((await download(worker,"geoCache_"+name+".json")).equals(await download(service,"geoCache_"+name+".json")));
 console.log("PASS real reassigned worker workbook and GeoCache pair access, former pair denied");
 const saved=expect(await worker.rpc("amimaper_save_status",{p_file:name,p_rows:[{meter_id:"00001",address:"가상 0",lat:36,lng:127}],p_status:"완료",p_no_coord:false}));
 assert.deepEqual(saved,[{meter_id:"00001"}]);
 assert.equal(expect(await worker.from("meters").select("status").eq("data_file",name).eq("meter_id","00001").single()).status,"완료");
 assert.equal(sql("SELECT status FROM public.meters WHERE data_file='old.xlsx' AND meter_id='99999';"),"완료");
 phase="real legacy administrative RPC contract";
 await checkLegacyRpc({api:api.origin,anon:cfg.ANON_KEY,service,admin,worker,sql,options});
 phase="real Storage events and inventory synchronization";
 await checkLocalStorageEvents({api:api.origin,serviceKey:cfg.SERVICE_ROLE_KEY,service,admin,worker,sql,expect});
 phase="real Realtime same-file collaboration and session lifecycle";
 const oldSession=await checkLocalRealtime({api:api.origin,anon:cfg.ANON_KEY,service,admin,worker,sql,password,file:name,expect,options});
 phase="revoked actual session REST and Storage";
 const stale=createClient(api.origin,cfg.ANON_KEY,{...options,global:{headers:{Authorization:"Bearer "+oldSession.access_token}}});
 const profile=await stale.rpc("amimaper_auth_profile");assert(profile.error||profile.data.length===0);
 assert((await stale.storage.from("excels").download(name)).error);
 assert((await stale.storage.from("excels").download("geoCache_"+name+".json")).error);
 console.log("PASS actual local Supabase Auth MFA, private Storage, REST pipeline 371 addresses, explicit assignment, status save and revoked session; no live Kakao");
}
main().catch(e=>{console.error("Local Supabase integration failed at "+phase+": "+(e.code||e.message));process.exitCode=1;});
