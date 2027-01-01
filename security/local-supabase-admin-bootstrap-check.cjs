// Disposable integration only: no actual administrator or password export.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
async function checkAdminBootstrap({api,anonKey,service,sql,expect,options,totp}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const target="fixture-first-admin",second="fixture-second-admin",operation=randomUUID(),password=randomBytes(24).toString("hex");
 const q=x=>"'"+String(x).replace(/'/g,"''")+"'";
 const client=createClient(api,anonKey,options),anon=createClient(api,anonKey,options);
 let authId;
 const jobState=()=>sql("SELECT state FROM amimaper_private.auth_admin_bootstrap WHERE singleton;");
 const reserve=(id,op)=>"SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.reserve_admin_bootstrap("+q(id)+","+q(op)+");";
 const denyReservation=(id,op)=>sql("SET amimaper.reviewed_cutover='approved-isolated-test'; DO $fixture$ BEGIN PERFORM amimaper_private.reserve_admin_bootstrap("+q(id)+","+q(op)+"); RAISE EXCEPTION 'Unexpected bootstrap reservation'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END $fixture$;");
 try{
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),"0");
  for(const role of ["anon","authenticated","service_role","authenticator"]){
   assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private.reserve_admin_bootstrap(text,uuid)','EXECUTE');"),"f");
   assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.auth_admin_bootstrap','SELECT');"),"f");
  }
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(target)+",'','관리자',false,'OFF','legacy-fixture'),("+q(second)+",'','관리자',false,'OFF','legacy-fixture');");
  const alias=sql(reserve(target,operation));
  assert.equal(alias,await legacyIdPreviewEmail(target));assert.equal(jobState(),"pending");
  denyReservation(second,randomUUID());
  const created=expect(await service.auth.admin.createUser({email:alias,password,email_confirm:true,app_metadata:{amimaper_admin_bootstrap_operation:operation}}));
  authId=created.user.id;
  sql("DO $fixture$ BEGIN INSERT INTO amimaper_private.auth_links(auth_user_id,legacy_user_id) VALUES("+q(authId)+","+q(target)+"); RAISE EXCEPTION 'Unexpected unaudited bootstrap link'; EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'Audited delivery required' THEN RAISE; END IF; END $fixture$;");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links WHERE auth_user_id="+q(authId)+";"),"0");
  assert.equal(jobState(),"pending");
  console.log("PASS unaudited bootstrap link denied without consuming reservation");
  const delivered=await require("./local-supabase-admin-handoff-reissue-check.cjs").checkAdminHandoffReissue({api,anonKey,service,sql,expect,options,totp,operationId:operation,authId,target,password,purpose:"admin_bootstrap",confirm:(c,op)=>c.rpc("amimaper_confirm_admin_bootstrap",{p_operation:op})});
  expect(await signInWithLegacyIdPreview(client,target,delivered));
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert.equal((await client.rpc("amimaper_confirm_admin_bootstrap",{p_operation:operation})).error?.code,"42501");
  assert((await anon.rpc("amimaper_confirm_admin_bootstrap",{p_operation:operation})).error);
  const factor=expect(await client.auth.mfa.enroll({factorType:"totp",friendlyName:"bootstrap-fixture"}));
  if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
  expect(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));
  assert.equal(expect(await client.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal2");
  assert.equal((await client.rpc("amimaper_confirm_admin_bootstrap",{p_operation:randomUUID()})).error?.code,"42501");
  assert.equal(expect(await client.rpc("amimaper_confirm_admin_bootstrap",{p_operation:operation})),true);
  assert.equal(jobState(),"linked");
  const regularPassword="New-"+randomBytes(20).toString("hex")+"!a9";
  await require("./local-supabase-first-login-check.cjs").completeFirstLogin({api,anonKey,service,client,sql,expect,options,target,initialPassword:delivered,totp,factor,passwordForFixture:regularPassword});
  const p=expect(await client.rpc("amimaper_auth_profile"));
  assert.equal(p.length,1);assert.equal(p[0].id,target);assert.equal(p[0].worker_type,"관리자");
  assert((await client.from("users").select("password")).error);
  assert.equal((await client.rpc("amimaper_confirm_admin_bootstrap",{p_operation:operation})).error?.code,"42501");
  denyReservation(second,randomUUID());
  console.log("PASS actual one-time owner-reserved first administrator bootstrap, MFA-gated link, duplicate denial and credential isolation");
  await require("./local-supabase-admin-continuity-check.cjs").checkAdminContinuity({api,anonKey,service,sql,expect,options,totp,regular:client,regularId:authId,regularTarget:target,regularPassword,regularFactor:factor,standbyTarget:second});
  // The continuity fixture has deleted its synthetic standby identity.
  // A missing target is a distinct authorization denial, not a duplicate.
  assert.equal(sql("SELECT count(*) FROM public.users WHERE id="+q(second)+";"),"0");
  sql("SET amimaper.reviewed_cutover='approved-isolated-test'; DO $fixture$ BEGIN PERFORM amimaper_private.reserve_admin_bootstrap("+q(second)+","+q(randomUUID())+"); RAISE EXCEPTION 'Unexpected missing target reservation'; EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'Unsupported first administrator' THEN RAISE; END IF; END $fixture$;");
  // Re-create an unlinked eligible synthetic target to verify the original
  // singleton/linked-admin denial independently of the missing-row check.
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(second)+",'','관리자',false,'OFF','legacy-fixture');");
  denyReservation(second,randomUUID());
  assert.equal(jobState(),"linked");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),"1");
  console.log("PASS post-continuity missing-target and eligible-target bootstrap denial");
 }finally{
  await client.auth.signOut({scope:"local"});
  sql("DELETE FROM public.users WHERE id IN ("+q(target)+","+q(second)+"); DELETE FROM amimaper_private.auth_admin_bootstrap WHERE singleton; DELETE FROM amimaper_private.admin_handoff_reissues WHERE target_id IN ("+q(target)+","+q(second)+"); DELETE FROM amimaper_private.credential_handoff_journal WHERE target_id IN ("+q(target)+","+q(second)+");");
  if(authId)expect(await service.auth.admin.deleteUser(authId));
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),"0");
 }
}
module.exports={checkAdminBootstrap};
