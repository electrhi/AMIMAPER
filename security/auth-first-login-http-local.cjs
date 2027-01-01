// Local-only HTTP adapter. Never import in Vite, expose on a public listener,
// or configure with hosted keys. No request-body logging.
const {createServer}=require("node:http");
const {createClient}=require("@supabase/supabase-js");
const {changeInitialPassword}=require("./auth-first-login-local-candidate.cjs");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function createFirstLoginServer({api,anonKey,service}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=="true"||api!=="http://127.0.0.1:54321")throw Error("ISOLATED_ONLY");
 const origin="http://127.0.0.1:4173";
 let active=0;
 return createServer({requestTimeout:20000,headersTimeout:10000},async(req,res)=>{
  const allowed=req.headers.origin===origin;
  const reply=(status,value)=>{
   if(res.headersSent||res.destroyed)return;
   res.writeHead(status,{"Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin",...(allowed?{"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, content-type"}:{})});
   res.end(status===204?undefined:JSON.stringify(value));
  };
  if(req.url!=="/first-login")return reply(404,{error:"not_found"});
  if(!allowed)return reply(403,{error:"origin_denied"});
  if(req.method==="OPTIONS")return reply(204);
  if(req.method!=="POST")return reply(405,{error:"method"});
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||""))return reply(415,{error:"content_type"});
  const token=typeof req.headers.authorization==="string"&&req.headers.authorization.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i)?.[1];
  if(!token||token.length>8192)return reply(401,{error:"unauthorized"});
  if(active>=4)return reply(503,{error:"unavailable"});
  active++;
  try{
   const length=req.headers["content-length"];
   if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>8192))return reply(413,{error:"invalid_request"});
   const parts=[];let n=0;
   for await(const chunk of req){n+=chunk.length;if(n>8192){reply(413,{error:"invalid_request"});return;}parts.push(chunk);}
   let body;
   try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));}
   catch{return reply(400,{error:"invalid_request"});}
   if(!body||Array.isArray(body)||typeof body!=="object"||Object.keys(body).sort().join(",")!=="operationId,password"||!uuid.test(body.operationId)||typeof body.password!=="string")return reply(400,{error:"invalid_request"});
   const caller=createClient(api,anonKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{headers:{Authorization:"Bearer "+token}}});
   // getUser(token) verifies the supplied JWT at Auth; the reservation uses
   // that same caller JWT and checks current session, link, MFA and job.
   const verified=await caller.auth.getUser(token);
   if(verified.error||!uuid.test(verified.data?.user?.id))return reply(401,{error:"unauthorized"});
   const bound={auth:{getUser:()=>caller.auth.getUser(token)},rpc:(name,args)=>caller.rpc(name,args)};
   try{
    const result=await changeInitialPassword({api,caller:bound,service},body);
    return reply(200,result);
   }catch(e){
    if(e.message==="INVALID_NEW_PASSWORD")return reply(400,{error:"invalid_request"});
    return reply(409,{error:"change_not_confirmed",operationId:body.operationId});
   }
  }catch{return reply(503,{error:"unavailable"});}
  finally{active--;}
 });
}
module.exports={createFirstLoginServer};
