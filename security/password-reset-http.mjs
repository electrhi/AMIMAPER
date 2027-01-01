// REVIEW ONLY: dependency-injected HTTP handler, not deployed or imported by Vite.
// verifyToken MUST call Supabase Auth getUser(token) with the same project's server client.
// service MUST be a separate service-role client, never configured with the caller's JWT.
import {resetLinkedWorkerPassword} from "./password-reset-service.mjs";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function readBounded(req){
 if(!req.body)throw Error("INVALID");
 const reader=req.body.getReader(),parts=[];let total=0;
 try {
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>8192){await reader.cancel();throw Error("TOO_LARGE");}parts.push(value);}
 } finally {reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}
export function createPasswordResetHttp({enabled=false,origin,verifyToken,service}){
 return async req=>{
  const requestOrigin=req.headers.get("origin"),allowed=!!origin&&requestOrigin===origin;
  const headers={"Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin",...(allowed?{"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info"}:{})};
  const json=(status,value)=>new Response(JSON.stringify(value),{status,headers});
  if(!enabled)return json(503,{error:"disabled"});
  if(!allowed)return json(403,{error:"origin_denied"});
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(req.method!=="POST")return json(405,{error:"method_not_allowed"});
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")||""))return json(415,{error:"invalid_content_type"});
  const token=req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i)?.[1];
  if(!token||token.length>8192)return json(401,{error:"unauthorized"});
  let actor,session;
  try {
   const verified=await verifyToken(token); // server validates signature, expiry, project and user
   if(verified.error||!uuid.test(verified.data?.user?.id))throw Error("Forbidden");
   const payload=JSON.parse(atob(token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/")));
   if(payload.sub!==verified.data.user.id||payload.role!=="authenticated"||payload.aal!=="aal2"||!uuid.test(payload.session_id)||!Number.isFinite(payload.exp)||payload.exp<=Date.now()/1000)throw Error("Forbidden");
   actor=payload.sub;session=payload.session_id;
  }catch{return json(403,{error:"forbidden"});}
  let b;try{b=await readBounded(req);}catch(e){return json(e.message==="TOO_LARGE"?413:400,{error:"invalid_request"});}
  if(!b||typeof b!=="object"||Array.isArray(b)||!uuid.test(b.operationId))return json(400,{error:"invalid_request"});
  if(b.action==="status"){
   if(Object.keys(b).sort().join(",")!=="action,operationId")return json(400,{error:"invalid_request"});
   try{
    const r=await service.rpc("amimaper_password_reset_status_server",{p_actor:actor,p_session:session,p_operation:b.operationId});
    if(r.error||!["pending_review","completed","not_found"].includes(r.data))throw Error("Denied");
    return json(200,{operationId:b.operationId,status:r.data});
   }catch{return json(403,{error:"status_unavailable"});}
  }
  if(b.action!=="reset"||Object.keys(b).sort().join(",")!=="action,operationId,password,target")return json(400,{error:"invalid_request"});
  // Adapt the existing, tested orchestration to a service-only reservation.
  const caller={auth:{getUser:async()=>({data:{user:{id:actor}}})},rpc:async(name,args)=>{
   if(name!=="amimaper_begin_password_reset")throw Error("Denied");
   return service.rpc("amimaper_begin_password_reset_server",{p_actor:actor,p_session:session,...args});
  }};
  try {return json(200,await resetLinkedWorkerPassword({caller,service},b));}
  catch(e){return e.message==="INVALID_RESET_REQUEST"?json(400,{error:"invalid_request"}):json(409,{error:"reset_not_confirmed",operationId:b.operationId});}
 };
}
