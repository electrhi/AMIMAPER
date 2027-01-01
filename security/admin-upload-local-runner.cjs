// REVIEW ONLY. Node 22 local test runner, never imported into Vite/browser.
// Explicit one-step invocation; no deployment, public endpoint or scheduler.
const {randomUUID}=require("node:crypto");
const {advanceUploadPipeline}=require("./admin-upload-pipeline.cjs");
const {createKakaoLookup}=require("./admin-upload-kakao.cjs");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RPC=new Set([
 "amimaper_begin_upload_dispatch","amimaper_finish_upload_dispatch","amimaper_upload_next_step",
 "amimaper_claim_upload_validation","amimaper_finish_upload_validation","amimaper_claim_upload_preparation",
 "amimaper_init_upload_batches","amimaper_claim_upload_batch","amimaper_finish_upload_batch",
 "amimaper_claim_upload_finalization","amimaper_read_upload_batch_results","amimaper_finish_upload_finalization",
 "amimaper_claim_upload_registration","amimaper_upload_registration_generation","amimaper_finish_upload_registration","amimaper_fail_upload_registration"
]);
const MB=1024*1024;
function operation(v){if(typeof v!=="string"||!UUID.test(v))throw Error("INVALID_OPERATION");}
function localConfig(env){
 if(env.AMIMAPER_LOCAL_UPLOAD_ENABLED!=="true")throw Error("LOCAL_RUNNER_DISABLED");
 const u=new URL(env.AMIMAPER_LOCAL_SUPABASE_URL||"");
 if(u.protocol!=="http:"||!["127.0.0.1","[::1]"].includes(u.hostname)||u.username||u.password||u.pathname!=="/"||u.search||u.hash)throw Error("LOCAL_URL_REQUIRED");
 const key=env.AMIMAPER_LOCAL_SERVICE_ROLE_KEY||"";
 // Only legacy local service-role JWTs are supported by this candidate.
 let claims;try{if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)||key.length>8192)throw Error();claims=JSON.parse(Buffer.from(key.split(".")[1],"base64url").toString("utf8"));}catch{throw Error("LOCAL_SERVICE_ROLE_REQUIRED");}
 if(claims.role!=="service_role")throw Error("LOCAL_SERVICE_ROLE_REQUIRED");
 return {origin:u.origin,key};
}
async function boundedJson(response,limit=8*MB){
 if(!response.body)throw Error("EMPTY_RESPONSE");
 const parts=[];let n=0;
 for await(const chunk of response.body){n+=chunk.byteLength;if(n>limit)throw Error("RESPONSE_TOO_LARGE");parts.push(Buffer.from(chunk));}
 try{return JSON.parse(Buffer.concat(parts,n).toString("utf8"));}catch{throw Error("INVALID_RESPONSE");}
}
function createLocalAdapters(env,operationId){
 operation(operationId);
 const {origin,key}=localConfig(env),prefix="incoming/secure/"+operationId;
 const auth={apikey:key,authorization:"Bearer "+key};
 async function request(path,init={}){
  // Reject redirects rather than forwarding a privileged request to another host.
  const res=await fetch(origin+path,{...init,headers:{...auth,...init.headers},redirect:"error",signal:AbortSignal.timeout(60000)});
  if(!res.ok){await res.body?.cancel();throw Error("LOCAL_API_REQUEST_FAILED");}
  return res;
 }
 function objectPath(bucket,path,write){
  if(bucket!=="excels"||typeof path!=="string")throw Error("OBJECT_PATH_DENIED");
  const own=[prefix+".xlsx",prefix+"/prepared.xlsx",prefix+"/geoCache.json"].includes(path);
  const root=/^(?:[\w.\-가-힣]+\.xlsx|geoCache_[\w.\-가-힣]+\.xlsx\.json)$/i.test(path)&&Buffer.byteLength(path)<=255;
  if((!own&&!root)||(write&&path===prefix+".xlsx"))throw Error("OBJECT_PATH_DENIED");
  return path.split("/").map(encodeURIComponent).join("/");
 }
 async function rpc(name,args){
  if(!RPC.has(name)||!args||args.p_operation!==operationId)throw Error("RPC_DENIED");
  const body=JSON.stringify(args);
  if(Buffer.byteLength(body)>64*MB)throw Error("REQUEST_TOO_LARGE");
  return boundedJson(await request("/rest/v1/rpc/"+name,{method:"POST",headers:{"content-type":"application/json"},body}));
 }
 async function openObject(bucket,path){
  const p=objectPath(bucket,path,false),res=await request("/storage/v1/object/authenticated/excels/"+p);
  if(!res.body)throw Error("EMPTY_OBJECT");
  return (async function*(){let n=0;for await(const chunk of res.body){n+=chunk.byteLength;if(n>50*MB)throw Error("OBJECT_TOO_LARGE");yield chunk;}})();
 }
 async function createObject(bucket,path,bytes,opts){
  const p=objectPath(bucket,path,true);
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>50*MB||opts?.upsert!==false||!["application/json","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(opts.contentType))throw Error("INVALID_OBJECT_WRITE");
  const data=await boundedJson(await request("/storage/v1/object/excels/"+p,{method:"POST",headers:{"content-type":opts.contentType,"x-upsert":"false","cache-control":"no-store"},body:bytes}),65536);
  if(data?.Key!=="excels/"+path)throw Error("OBJECT_WRITE_UNCONFIRMED");
  return {path};
 }
 // Disabled unless the local operator explicitly confirms test-only data.
 const lookup=createKakaoLookup(env);
 return {rpc,openObject,createObject,...(lookup?{lookup}:{})};
}
async function runOneLocalStep(adapters,operationId){
 operation(operationId);
 const invocation=randomUUID(),args={p_operation:operationId,p_invocation:invocation};
 if(await adapters.rpc("amimaper_begin_upload_dispatch",args)!==true)throw Error("DISPATCH_UNCONFIRMED");
 // Any thrown or uncertain outcome leaves the dispatch row running. Do not
 // release it in finally, automatically retry or report success.
 const result=await advanceUploadPipeline(adapters,operationId);
 if(await adapters.rpc("amimaper_finish_upload_dispatch",{...args,p_review:result.status==="needs_review"})!==true)throw Error("DISPATCH_RESULT_UNCONFIRMED");
 return result;
}
module.exports={createLocalAdapters,runOneLocalStep};
if(require.main===module){
 (async()=>{
  if(process.argv.length!==3)throw Error("INVALID_OPERATION");
  const id=process.argv[2];
  const result=await runOneLocalStep(createLocalAdapters(process.env,id),id);
  console.log(JSON.stringify(result));
 })().catch(()=>{console.error("Local upload step not confirmed; inspect the isolated job before any further invocation.");process.exitCode=1;});
}
