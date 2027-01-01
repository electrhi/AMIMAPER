// REVIEW ONLY: server-side webhook adapter, isolated execution only.
// Never bundle in Vite. No automatic listener, deploy or production credentials.
const {createHash,timingSafeEqual}=require("node:crypto");
const {createHandler,eventFiles}=require("./storage-event-candidate.cjs");
const {validateWorkbook}=require("./workbook-preflight.cjs");
const MB=1024*1024;
const hash=s=>createHash("sha256").update(s).digest();
const validVersion=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const fileName=f=>typeof f==="string"&&Buffer.byteLength(f)<=220&&/^[^/\\\x00-\x1f\x7f]+\.xlsx?$/i.test(f)&&!/^geoCache_/i.test(f);
async function bounded(res,max){
 if(!res.body)throw Error("EMPTY_BODY");
 const n=res.headers.get("content-length");
 if(n!==null&&(!/^\d+$/.test(n)||Number(n)>max)){await res.body.cancel();throw Error("BODY_LIMIT");}
 const parts=[];let size=0;
 for await(const chunk of res.body){size+=chunk.byteLength;if(size>max)throw Error("BODY_LIMIT");parts.push(Buffer.from(chunk));}
 return Buffer.concat(parts,size);
}
function createLocalWebhook({api,key,secret,fetchImpl=fetch}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=="true"||api!=="http://127.0.0.1:54321")throw Error("ISOLATED_ONLY");
 if(typeof secret!=="string"||secret.length<32||secret.length>256||typeof key!=="string"||key.length>8192)throw Error("INVALID_CONFIG");
 let claims;try{claims=JSON.parse(Buffer.from(key.split(".")[1],"base64url").toString("utf8"));}catch{throw Error("INVALID_SERVICE_KEY");}
 if(claims.role!=="service_role")throw Error("INVALID_SERVICE_KEY");
 let busy=false;
 async function request(path,init={}){
  const res=await fetchImpl(api+path,{...init,headers:{apikey:key,authorization:"Bearer "+key,...init.headers},redirect:"error",signal:AbortSignal.timeout(10000)});
  if(!res.ok){await res.body?.cancel();throw Error("UPSTREAM_FAILURE");}return res;
 }
 async function rpc(name,args){
  if(!["amimaper_webhook_object_exists","amimaper_webhook_generation","amimaper_publish_generation"].includes(name))throw Error("RPC_DENIED");
  const body=JSON.stringify(args);if(Buffer.byteLength(body)>64*MB)throw Error("RPC_LIMIT");
  const res=await request("/rest/v1/rpc/"+name,{method:"POST",headers:{"content-type":"application/json"},body});
  const bytes=res.status===204?Buffer.alloc(0):await bounded(res,65536);
  const value=bytes.length?JSON.parse(bytes.toString("utf8")):null;
  if(name==="amimaper_webhook_object_exists"&&typeof value!=="boolean")throw Error("INVALID_EXISTENCE");
  if(name==="amimaper_webhook_generation"&&value!==null&&!validVersion(value))throw Error("INVALID_GENERATION");
  return value;
 }
 async function object(name,max){
  // A Storage 404 may also mean access denied. Only the trusted DB existence
  // RPC may classify a file as absent; all download failures remain errors.
  if(!await rpc("amimaper_webhook_object_exists",{p_name:name}))return null;
  const bytes=await bounded(await request("/storage/v1/object/authenticated/excels/"+encodeURIComponent(name)),max);
  if(!bytes.length)throw Error("EMPTY_OBJECT");
  return bytes;
 }
 const handle=createHandler({secret,rpc,generationFor:(file,event)=>rpc("amimaper_webhook_generation",{p_file:file,p_revision:event.revision}),snapshot:async file=>{
  if(!fileName(file)||!file.toLowerCase().endsWith(".xlsx"))throw Error("UNSUPPORTED_WORKBOOK");
  const workbook=await object(file,50*MB);
  if(!workbook)return {workbook:null,cache:null};
  validateWorkbook(workbook,workbook.length);
  const cache=await object("geoCache_"+file+".json",16*MB);
  if(cache){const parsed=JSON.parse(cache.toString("utf8"));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("INVALID_CACHE");}
  return {workbook,cache};
 }});
 return async function route(req,res){
  const finish=code=>{if(!res.headersSent)res.writeHead(code,{"Cache-Control":"no-store"}).end();};
  try{
   if(req.url!=="/storage-webhook")return finish(404);
   if(req.method!=="POST")return finish(405);
   const header=req.headers.authorization;
   if(typeof header!=="string"||header.length>263||!timingSafeEqual(hash(header),hash("Bearer "+secret)))return finish(401);
   if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||""))return finish(415);
   if(busy)return finish(503);
   busy=true;
   try{
    const parts=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>16384)return finish(413);parts.push(chunk);}
    let event,files;
    try{event=JSON.parse(Buffer.concat(parts).toString("utf8"));files=eventFiles(event);}
    catch{return finish(400);}
    if(files.length!==1||!fileName(files[0])||!validVersion(event.revision))return finish(400);
    if(!files[0].toLowerCase().endsWith(".xlsx"))return finish(422);
    await handle(secret,event);return finish(204);
   }finally{busy=false;}
  }catch{return finish(503);}
 };
}
module.exports={createLocalWebhook};
