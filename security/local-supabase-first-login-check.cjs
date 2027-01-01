// Shared real Auth test for worker, first admin, additional admin.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {changeInitialPassword}=require("./auth-first-login-local-candidate.cjs");
async function completeFirstLogin({api,anonKey,service,client,sql,expect,options,target,initialPassword,workbook=false,totp,factor,passwordForFixture}){
 const {signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const session=expect(await client.auth.getSession()).session;
 const authId=session.user.id;
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"password_change_required");
 assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_jobs WHERE auth_user_id="+q(authId)+" AND completed_at IS NULL;"),"1");
 if(workbook){
  for(const name of ["old.xlsx","geoCache_old.xlsx.json"])assert((await client.storage.from("excels").download(name)).error);
  assert.deepEqual(expect(await client.from("meters").select("meter_id").eq("data_file","old.xlsx")),[]);
 }
 assert((await client.rpc("amimaper_finish_first_login_change",{p_operation:randomUUID(),p_auth_user:authId})).error);
 await assert.rejects(changeInitialPassword({api,caller:client,service},{password:initialPassword,operationId:randomUUID()}),/INVALID_NEW_PASSWORD/);
 const password=passwordForFixture??("New-"+randomBytes(20).toString("hex")+"!a9"),op=randomUUID();
 const oldToken=session.access_token;
 const http=require("./auth-first-login-http-local.cjs").createFirstLoginServer({api,anonKey,service});
 await new Promise((resolve,reject)=>{http.once("error",reject);http.listen(0,"127.0.0.1",resolve);});
 try{
  const endpoint="http://127.0.0.1:"+http.address().port+"/first-login";
  const post=(body,token=session.access_token,origin="http://127.0.0.1:4173")=>fetch(endpoint,{method:"POST",headers:{Origin:origin,Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  assert.equal((await post({operationId:op,password},session.access_token,"http://invalid.example")).status,403);
  assert.equal((await post({operationId:op,password},"invalid")).status,401);
  assert.equal((await post({operationId:op,password,target:"other"})).status,400);
  assert.equal((await post({operationId:op,password:"x".repeat(9000)})).status,413);
  assert.equal((await post({operationId:op,password:initialPassword})).status,400);
  const response=await post({operationId:op,password});
  assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
  assert.deepEqual(await response.json(),{ok:true,operationId:op});
  assert.equal((await post({operationId:op,password})).status>=400,true);
 }finally{http.closeAllConnections();await new Promise(resolve=>http.close(resolve));}
 console.log("PASS real loopback first-login HTTP Auth token, origin, body limits, update and replay denial");
 const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+oldToken}}});
 const denied=await stale.rpc("amimaper_auth_profile");assert(denied.error||denied.data.length===0);
 if(workbook)assert((await stale.storage.from("excels").download("old.xlsx")).error);
 const probe=createClient(api,anonKey,options);
 assert((await signInWithLegacyIdPreview(probe,target,initialPassword)).error);
 expect(await signInWithLegacyIdPreview(client,target,password));
 if(factor){
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"mfa_required");
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
  expect(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));
 }
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"ready");
 assert.equal(expect(await client.rpc("amimaper_auth_profile"))[0].id,target);
 if(workbook)for(const name of ["old.xlsx","geoCache_old.xlsx.json"])expect(await client.storage.from("excels").download(name));
 assert((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
 console.log("PASS real first login gate, initial password rejection, confirmed change, old token denial and fresh session");
}
module.exports={completeFirstLogin};
