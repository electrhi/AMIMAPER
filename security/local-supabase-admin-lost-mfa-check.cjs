// Real disposable Auth lost-TOTP recovery for an already onboarded admin.
// Owner approval is represented by fixture SQL; human identity proof and
// distributed Auth writer drain are required externally in production.
const assert=require("node:assert/strict");
const {randomBytes,randomUUID}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {completeFirstLogin}=require("./local-supabase-first-login-check.cjs");
async function checkLostMfa({api,anonKey,service,admin,worker,client,sql,expect,options,totp,target,authId,factor}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");assert.equal(api,"http://127.0.0.1:54321");
 const {signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'",setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const op=randomUUID(),approve=(c,id=op)=>c.rpc("amimaper_approve_admin_mfa_recovery",{p_target:authId,p_operation:id});
 const reserve=(id=op)=>"amimaper_private.reserve_admin_mfa_recovery("+q(id)+",true)";
 const prepare="amimaper_private.prepare_admin_mfa_enrollment("+q(op)+")";
 const finish=(id,review=true)=>"amimaper_private.finish_admin_mfa_recovery("+q(op)+","+q(id)+","+review+")";
 const deny=(expr,code)=>sql(setup+"DO $fixture$ BEGIN PERFORM "+expr+"; RAISE EXCEPTION 'Unexpected MFA recovery'; EXCEPTION WHEN SQLSTATE '"+code+"' THEN NULL; END $fixture$;");
 const state=()=>sql("SELECT state FROM amimaper_private.admin_mfa_recovery_jobs WHERE operation_id="+q(op)+";");
 const mfa=async(c,f)=>{if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));expect(await c.auth.mfa.challengeAndVerify({factorId:f.id,code:totp(f.totp.secret)}));};
 for(const role of ["anon","authenticated","service_role","authenticator"]){
  for(const sig of ["admin_mfa_recovery_guard(uuid)","reserve_admin_mfa_recovery(uuid,boolean)","prepare_admin_mfa_enrollment(uuid)","finish_admin_mfa_recovery(uuid,uuid,boolean)"])assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
  assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.admin_mfa_recovery_jobs','SELECT');"),"f");
 }
 deny(reserve(),"42501");
 for(const c of [worker,client,service].filter(Boolean))assert.equal((await approve(c)).error?.code,"42501");
 const expired=randomUUID();assert.equal(expect(await approve(admin,expired)),true);
 sql("UPDATE amimaper_private.admin_mfa_recovery_jobs SET expires_at=clock_timestamp()-interval '1 second' WHERE operation_id="+q(expired)+";");
 deny(reserve(expired),"42501");
 assert.equal(expect(await approve(admin)),true);assert.equal(state(),"approved");
 const oldSession=expect(await client.auth.getSession()).session;
 const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+oldSession.access_token}}});
 assert.equal(sql(setup+"SELECT "+reserve()+";"),"t");assert.equal(state(),"reserved");
 assert.deepEqual(expect(await stale.rpc("amimaper_auth_profile")),[]);
 assert((await stale.storage.from("excels").download("old.xlsx")).error);
 assert((await service.rpc("amimaper_finish_first_login_change",{p_operation:op,p_auth_user:authId})).error);
 deny(reserve(),"55000");deny(prepare,"55000");
 // Actual supported Auth Admin API: do not directly write Auth tables.
 expect(await service.auth.admin.mfa.deleteFactor({id:factor.id,userId:authId}));
 deny(prepare,"55000"); // missing reissue marker
 const temp=randomBytes(24).toString("hex"),u=expect(await service.auth.admin.getUserById(authId)).user;
 const updated=expect(await service.auth.admin.updateUserById(authId,{password:temp,app_metadata:{...u.app_metadata,amimaper_admin_mfa_recovery:op}})).user;
 assert.equal(updated.id,authId);
 assert.equal(sql(setup+"SELECT "+prepare+";"),"t");assert.equal(state(),"enrollment");
 deny(finish(factor.id),"42501");
 expect(await signInWithLegacyIdPreview(client,target,temp));
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"mfa_required");
 assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 const replacement=expect(await client.auth.mfa.enroll({factorType:"totp",friendlyName:"replacement-fixture"}));
 assert.notEqual(replacement.id,factor.id);
 deny(finish(replacement.id),"42501");
 await mfa(client,replacement);
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
 assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 assert((await client.storage.from("excels").download("old.xlsx")).error);
 deny(finish(replacement.id,false),"42501");
 deny(finish(replacement.id),"42501");
 assert.equal(state(),"enrollment");
 assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 const delivered=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:op,authId,target,password:temp,purpose:"admin_mfa_recovery"});
 assert.equal(delivered,temp);
 console.log("PASS lost-factor admin recovery requires durable disclosure even with verified replacement OTP and owner review");
 assert.equal(sql(setup+"SELECT "+finish(replacement.id)+";"),"t");assert.equal(state(),"rearmed");
 deny(finish(replacement.id),"55000");
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"unavailable");
 assert((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
 expect(await signInWithLegacyIdPreview(client,target,temp));
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"mfa_required");await mfa(client,replacement);
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"password_change_required");
 assert((await client.rpc("amimaper_begin_first_login_change",{p_operation:op})).error);
 await completeFirstLogin({api,anonKey,service,client,sql,expect,options,target,initialPassword:temp,totp,factor:replacement});
 const p=await stale.rpc("amimaper_auth_profile");assert(p.error||p.data.length===0);
 assert.equal(expect(await client.rpc("amimaper_auth_profile"))[0].id,target);
 console.log("PASS real administrator lost TOTP, peer approval, owner quarantine, Auth factor removal, new verified factor, old session denial and fresh initial password change");
 return replacement;
}
module.exports={checkLostMfa};
