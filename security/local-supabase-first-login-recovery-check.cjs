// Actual disposable Auth worker credential reissue. No hosted access,
// no general-purpose recovery endpoint, no credential logging.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {completeFirstLogin}=require("./local-supabase-first-login-check.cjs");
async function checkFirstLoginRecovery({api,anonKey,service,client,sql,expect,options,target,authId,previous,oldPassword,admin,worker,totp,factor}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const {signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const isAdmin=Boolean(factor),prefix=isAdmin?"admin_":"";
 const op=randomUUID(),args=[authId,previous,op].map(q).join(",");
 const approve=(c,id=op)=>c.rpc("amimaper_approve_admin_first_login_recovery",{p_target:authId,p_previous:previous,p_operation:id});
 const mfa=async c=>{if(!isAdmin)return;if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));expect(await c.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));};
 const reserve="amimaper_private.reserve_"+prefix+"first_login_recovery("+args+",true)";
 const finish="amimaper_private.finish_"+prefix+"first_login_recovery("+q(authId)+","+q(op)+")";
 const denied=(expr,code)=>sql(setup+"DO $fixture$ BEGIN PERFORM "+expr+"; RAISE EXCEPTION 'Unexpected recovery success'; EXCEPTION WHEN SQLSTATE '"+code+"' THEN NULL; END $fixture$;");
 const state=()=>sql("SELECT CASE WHEN completed_at IS NOT NULL THEN 'complete' WHEN operation_id IS NULL THEN 'rearmed' ELSE operation_id::text END FROM amimaper_private.first_login_jobs WHERE auth_user_id="+q(authId)+";");
 for(const role of ["anon","authenticated","service_role","authenticator"]){
  assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.admin_first_login_recovery_approvals','SELECT');"),"f");
  if(isAdmin)for(const sig of ["reserve_admin_first_login_recovery(uuid,uuid,uuid,boolean)","finish_admin_first_login_recovery(uuid,uuid)"])assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
  for(const sig of ["reserve_first_login_recovery(uuid,uuid,uuid,boolean)","finish_first_login_recovery(uuid,uuid)"])
   assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
  assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.first_login_recoveries','SELECT');"),"f");
 }
 const staleToken=expect(await client.auth.getSession()).session.access_token;
 const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+staleToken}}});
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
 denied("amimaper_private.reserve_"+prefix+"first_login_recovery("+args+",false)","42501");
 denied("amimaper_private.reserve_"+prefix+"first_login_recovery("+[authId,randomUUID(),op].map(q).join(",")+",true)","55000");
 if(isAdmin){
  denied(reserve,"42501");
  assert.equal((await approve(worker)).error?.code,"42501");
  assert.equal((await approve(client)).error?.code,"42501");
  assert.equal((await approve(service)).error?.code,"42501");
  const expired=randomUUID();assert.equal(expect(await approve(admin,expired)),true);
  sql("UPDATE amimaper_private.admin_first_login_recovery_approvals SET expires_at=clock_timestamp()-interval '1 second' WHERE operation_id="+q(expired)+";");
  denied("amimaper_private.reserve_admin_first_login_recovery("+[authId,previous,expired].map(q).join(",")+",true)","42501");
  assert.equal(expect(await approve(admin)),true);
 }
 assert.equal(state(),previous);
 // Even a normal reset must not start on a pending first-login account.
 sql("DO $fixture$ BEGIN INSERT INTO amimaper_private.password_reset_jobs(operation_id,actor_auth_id,actor_id,target_auth_id,target_id) VALUES(gen_random_uuid(),gen_random_uuid(),'fixture-actor',"+q(authId)+","+q(target)+"); RAISE EXCEPTION 'Unexpected reset'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END $fixture$;");
 assert.equal(sql(setup+"SELECT "+reserve+";"),"t");
 assert.equal(state(),op);
 denied(reserve,"55000");denied(finish,"55000");
 for(const attempt of [previous,op]){
  const d=await service.rpc("amimaper_finish_first_login_change",{p_operation:attempt,p_auth_user:authId});
  assert.equal(d.error?.code,"55000");
 }
 assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 // Trusted fixture operator performs the actual reissue only after the
 // preceding injected request has fully returned; never a blind replay.
 const temporary=randomBytes(24).toString("hex");
 const existing=expect(await service.auth.admin.getUserById(authId)).user;
 const updated=expect(await service.auth.admin.updateUserById(authId,{password:temporary,app_metadata:{...existing.app_metadata,amimaper_first_login_recovery:op}})).user;
 assert.equal(updated.id,authId);assert.equal(updated.app_metadata.amimaper_first_login_recovery,op);
 const probe=createClient(api,anonKey,options);
 assert((await signInWithLegacyIdPreview(probe,target,oldPassword)).error);
 expect(await signInWithLegacyIdPreview(probe,target,temporary));
 if(isAdmin){assert.equal(expect(await probe.rpc("amimaper_login_gate")),"mfa_required");await mfa(probe);}
 assert.equal(expect(await probe.rpc("amimaper_login_gate")),"review_required");
 assert.deepEqual(expect(await probe.rpc("amimaper_auth_profile")),[]);
 assert((await probe.storage.from("excels").download("old.xlsx")).error);
 // Only explicit owner confirmation rearms the gate; this does NOT grant
 // business access or allow any previously created session to change it.
 if(isAdmin){
  denied(finish,"42501");
  assert.equal(state(),op);
  assert.deepEqual(expect(await probe.rpc("amimaper_auth_profile")),[]);
  const delivered=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:op,authId,target,password:temporary,purpose:"admin_first_login_recovery"});
  assert.equal(delivered,temporary);
  console.log("PASS retained-factor admin recovery cannot rearm without current durable disclosure");
 }
 assert.equal(sql(setup+"SELECT "+finish+";"),"t");assert.equal(state(),"rearmed");
 denied(finish,"55000");
 assert.equal(expect(await probe.rpc("amimaper_login_gate")),"unavailable");
 assert((await probe.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
 const oldGate=await stale.rpc("amimaper_login_gate");assert(oldGate.error||oldGate.data==="unavailable");
 assert((await stale.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
 await probe.auth.signOut({scope:"local"});
 expect(await signInWithLegacyIdPreview(client,target,temporary));
 if(!isAdmin){
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
  assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error?.code,"42501");
  const received=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:op,authId,target,password:temporary,purpose:"worker_recovery"});
  assert.equal(received,temporary);
  console.log("PASS worker recovery requires current durable delivery rather than prior consumed audit");
 }
 if(isAdmin){assert.equal(expect(await client.rpc("amimaper_login_gate")),"mfa_required");await mfa(client);}
 assert.equal(expect(await client.rpc("amimaper_login_gate")),"password_change_required");
 for(const retired of [previous,op])assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:retired})).error?.code,"55000");
 await completeFirstLogin({api,anonKey,service,client,sql,expect,options,target,initialPassword:temporary,workbook:!isAdmin,totp,factor});
 assert.equal(state(),"complete");
 assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_recoveries WHERE operation_id="+q(op)+" AND previous_operation="+q(previous)+" AND finished_at IS NOT NULL;"),"1");
 console.log(isAdmin?"PASS real administrator retained TOTP recovery, independent MFA approval, expired approval denial and fresh MFA login":"PASS real worker first-login owner reissue, competing reset denial, stale operation/session denial, fresh password change and private data recovery");
}
module.exports={checkFirstLoginRecovery};
