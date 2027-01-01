// Emergency continuity drill BEFORE the main stack's application fixtures.
// Exactly two synthetic linked administrators: one ordinary, one standby.
// No special privileged account, bypass, or changes to the normal app flow.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {completeFirstLogin}=require("./local-supabase-first-login-check.cjs");
const {checkLostMfa}=require("./local-supabase-admin-lost-mfa-check.cjs");
async function checkAdminContinuity({api,anonKey,service,sql,expect,options,totp,regular,regularId,regularTarget,regularPassword,regularFactor,standbyTarget}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");assert.equal(api,"http://127.0.0.1:54321");
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const standby=createClient(api,anonKey,options);
 const op=randomUUID(),initial=randomBytes(24).toString("hex"),standbyPassword="New-"+randomBytes(20).toString("hex")+"!a9";
 const stats=()=>JSON.parse(sql("SELECT row_to_json(r) FROM amimaper_private.admin_recovery_readiness() r;"));
 const expectStats=(n,b,c,d)=>assert.deepEqual(stats(),{linked_admins:n,onboarded_admins:b,configured_for_approval:c,blocked_initial_or_reset:d});
 const challenge=async(c,f)=>{
  if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
  expect(await c.auth.mfa.challengeAndVerify({factorId:f.id,code:totp(f.totp.secret)}));
 };
 let standbyId;
 try{
  for(const role of ["anon","authenticated","service_role","authenticator"])assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private.admin_recovery_readiness()','EXECUTE');"),"f");
  expectStats(1,1,1,0);
  const alias=sql(setup+"SELECT amimaper_private.reserve_admin_enrollment("+q(standbyTarget)+","+q(op)+");");
  assert.equal(alias,await legacyIdPreviewEmail(standbyTarget));
  assert.equal(expect(await regular.rpc("amimaper_approve_admin_enrollment",{p_operation:op})),true);
  standbyId=expect(await service.auth.admin.createUser({email:alias,password:initial,email_confirm:true,app_metadata:{amimaper_admin_enrollment_operation:op}})).user.id;
  expect(await signInWithLegacyIdPreview(standby,standbyTarget,initial));
  const factor=expect(await standby.auth.mfa.enroll({factorType:"totp",friendlyName:"standby-fixture"}));
  await challenge(standby,factor);
  // Negative control: actual aal2 and valid approval are insufficient
  // without a consumed durable handoff, even with a leaked initial password.
  assert.equal(expect(await standby.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal2");
  assert.equal((await standby.rpc("amimaper_confirm_admin_enrollment",{p_operation:op})).error?.code,"42501");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links WHERE auth_user_id="+q(standbyId)+";"),"0");
  assert.equal(sql("SELECT state FROM amimaper_private.auth_admin_enrollment WHERE operation_id="+q(op)+";"),"approved");
  assert.deepEqual(expect(await standby.rpc("amimaper_auth_profile")),[]);
  assert.equal(sql("SELECT count(*) FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(op)+";"),"0");
  const delivered=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:op,authId:standbyId,target:standbyTarget,password:initial,purpose:"admin_enrollment"});
  assert.equal(delivered,initial);
  assert.equal(expect(await standby.rpc("amimaper_confirm_admin_enrollment",{p_operation:op})),true);
  console.log("PASS standby administrator missing durable audit denied even with actual aal2; audited delivery restores approved enrollment");
  expectStats(2,1,1,1);
  await completeFirstLogin({api,anonKey,service,client:standby,sql,expect,options,target:standbyTarget,initialPassword:delivered,totp,factor,passwordForFixture:standbyPassword});
  expectStats(2,2,2,0);
  // Simulate loss of both administrators' usable MFA sessions. Both still
  // have registered factors, illustrating why counts are not access proof.
  expect(await regular.auth.signOut({scope:"local"}));
  expect(await standby.auth.signOut({scope:"local"}));
  expect(await signInWithLegacyIdPreview(regular,regularTarget,regularPassword));
  expect(await signInWithLegacyIdPreview(standby,standbyTarget,standbyPassword));
  for(const c of [regular,standby]){
   assert.equal(expect(await c.rpc("amimaper_login_gate")),"mfa_required");
   assert.deepEqual(expect(await c.rpc("amimaper_auth_profile")),[]);
   assert.equal((await c.rpc("amimaper_admin_locations")).error?.code,"42501");
  }
  expectStats(2,2,2,0);
  const deniedOp=randomUUID();
  assert.equal((await regular.rpc("amimaper_approve_admin_mfa_recovery",{p_target:standbyId,p_operation:deniedOp})).error?.code,"42501");
  assert.equal((await standby.rpc("amimaper_approve_admin_mfa_recovery",{p_target:regularId,p_operation:deniedOp})).error?.code,"42501");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.admin_mfa_recovery_jobs WHERE operation_id="+q(deniedOp)+";"),"0");
  sql(setup+"DO $fixture$ BEGIN PERFORM amimaper_private.reserve_admin_mfa_recovery("+q(deniedOp)+",true); RAISE EXCEPTION 'Unexpected bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $fixture$;");
  console.log("PASS all synthetic administrator password-only sessions denied recovery approval; no emergency MFA bypass");
  // The independently held standby factor is available again. No special
  // privilege: use the exact peer-approved protocol already tested.
  await challenge(standby,factor);
  assert.equal(expect(await standby.rpc("amimaper_login_gate")),"ready");
  const replacement=await checkLostMfa({api,anonKey,service,admin:standby,client:regular,sql,expect,options,totp,target:regularTarget,authId:regularId,factor:regularFactor});
  assert.notEqual(replacement.id,regularFactor.id);
  assert.equal(expect(await regular.rpc("amimaper_login_gate")),"ready");
  assert.equal(expect(await regular.rpc("amimaper_auth_profile"))[0].id,regularTarget);
  assert.equal(expect(await standby.rpc("amimaper_auth_profile"))[0].id,standbyTarget);
  expectStats(2,2,2,0);
  console.log("PASS real pre-enrolled standby administrator MFA continuity drill and ordinary administrator recovery");
 }finally{
  await standby.auth.signOut({scope:"local"});
  sql("DELETE FROM amimaper_private.admin_mfa_recovery_jobs WHERE target_auth_id="+q(regularId)+" OR approver_auth_id="+q(standbyId||regularId)+"; DELETE FROM amimaper_private.auth_admin_enrollment WHERE target_id="+q(standbyTarget)+"; DELETE FROM amimaper_private.credential_handoff_journal WHERE target_id="+q(standbyTarget)+"; DELETE FROM public.users WHERE id="+q(standbyTarget)+";");
  if(standbyId)expect(await service.auth.admin.deleteUser(standbyId));
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),"1");
  assert.equal(sql("SELECT count(*) FROM public.users WHERE id="+q(standbyTarget)+";"),"0");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_admin_enrollment WHERE target_id="+q(standbyTarget)+";"),"0");
  if(standbyId)assert.equal(sql("SELECT count(*) FROM auth.users WHERE id="+q(standbyId)+";"),"0");
 }
}
module.exports={checkAdminContinuity};
