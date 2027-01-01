// REVIEW ONLY. Local Edge Function entrypoint candidate; never deploy as-is.
// Keep this file beside password-reset-http.mjs and password-reset-service.mjs.
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { createPasswordResetHttp } from "./password-reset-http.mjs";
const url=Deno.env.get("SUPABASE_URL")??"";
const anon=Deno.env.get("SUPABASE_ANON_KEY")??"";
const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const origin=Deno.env.get("AMIMAPER_PASSWORD_RESET_ORIGIN")??"";
let local=false;
try {
 const api=new URL(url),browser=new URL(origin);
 local=api.protocol==="http:"&&["127.0.0.1","localhost","[::1]","kong"].includes(api.hostname)
 && browser.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(browser.hostname)&&browser.origin===origin;
}catch{/* disabled */}
const enabled=Deno.env.get("AMIMAPER_PASSWORD_RESET_ENABLED")==="true"&&local&&!!anon&&!!key&&anon!==key;
if(!enabled){
 Deno.serve(()=>new Response('{"error":"disabled"}',{status:503,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}}));
}else{
 const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
 const verifier=createClient(url,anon,options);
 const service=createClient(url,key,options);
 Deno.serve(createPasswordResetHttp({enabled:true,origin,verifyToken:(token:string)=>verifier.auth.getUser(token),service}));
}
