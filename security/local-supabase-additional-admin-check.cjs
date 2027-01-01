// Real local additional-administrator enrollment. Synthetic identities only.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
async function checkAdditionalAdmin({api,anonKey,service,admin,worker,sql,expect,options,totp}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const ids=["fixture-additional-admin","fixture-expired-admin","fixture-recycled-admin"];
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const baseline=sql("SELECT count(*) FROM amimaper_private.auth_links;");
 const client=createClient(api,anonKey,options),anon=createClient(api,anonKey,options);
 const reserve=(id,op)=>sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.reserve_admin_enrollment("+q(id)+","+q(op)+");");
 const state=op=>sql("SELECT state FROM amimaper_private.auth_admin_enrollment WHERE operation_id="+q(op)+";");
 const approve=(c,op)=>c.rpc("amimaper_approve_admin_enrollment",{p_operation:op});
 const confirm=(c,op)=>c.rpc("amimaper_confirm_admin_enrollment",{p_operation:op});
 let authId;
 try{
  for(const role of ["anon","authenticated","service_role","authenticator"]){
   assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private.reserve_admin_enrollment(text,uuid)','EXECUTE');"),"f");
   assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.auth_admin_enrollment','SELECT');"),"f");
  }
  for(const id of ids)sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(id)+",'','관리자',false,'OFF','legacy-fixture');");
  const op=randomUUID(),alias=reserve(ids[0],op),password=randomBytes(24).toString("hex");
  assert.equal(alias,await legacyIdPreviewEmail(ids[0]));assert.equal(state(op),"reserved");
  assert((await approve(anon,op)).error);
  assert.equal((await approve(worker,op)).error?.code,"42501");
  assert.equal((await approve(service,op)).error?.code,"42501");
  assert.equal(expect(await approve(admin,op)),true);
  assert.equal(state(op),"approved");
  assert.equal((await confirm(admin,op)).error?.code,"42501");
  const created=expect(await service.auth.admin.createUser({email:alias,password,email_confirm:true,app_metadata:{amimaper_admin_enrollment_operation:op}}));
  authId=created.user.id;
  const delivered=await require("./local-supabase-admin-handoff-reissue-check.cjs").checkAdminHandoffReissue({api,anonKey,service,sql,expect,options,totp,operationId:op,authId,target:ids[0],password,purpose:"admin_enrollment",confirm});
  expect(await signInWithLegacyIdPreview(client,ids[0],delivered));
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert.equal((await confirm(client,op)).error?.code,"42501");
  const factor=expect(await client.auth.mfa.enroll({factorType:"totp",friendlyName:"additional-fixture"}));
  if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
  expect(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));
  assert.equal(expect(await client.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal2");
  assert.equal((await confirm(client,randomUUID())).error?.code,"42501");
  assert.equal(expect(await confirm(client,op)),true);assert.equal(state(op),"linked");
  const previous=randomUUID(),oldPassword="New-"+randomBytes(20).toString("hex")+"!a9";
  const {changeInitialPassword}=require("./auth-first-login-local-candidate.cjs");
  await assert.rejects(changeInitialPassword({api,caller:client,service:{auth:service.auth,rpc:async()=>({error:{code:"fixture-failure"}})}},{password:oldPassword,operationId:previous}),/FIRST_LOGIN_PENDING_REVIEW/);
  expect(await signInWithLegacyIdPreview(client,ids[0],oldPassword));
  if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));
  expect(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));
  await require("./local-supabase-first-login-recovery-check.cjs").checkFirstLoginRecovery({api,anonKey,service,client,sql,expect,options,target:ids[0],authId,previous,oldPassword,admin,worker,totp,factor});
  assert.equal(expect(await client.rpc("amimaper_auth_profile"))[0].id,ids[0]);
  assert.equal((await confirm(client,op)).error?.code,"42501");
  assert((await client.from("users").select("password")).error);
  const expired=randomUUID();reserve(ids[1],expired);
  sql("UPDATE amimaper_private.auth_admin_enrollment SET expires_at=clock_timestamp()-interval '1 second' WHERE operation_id="+q(expired)+";");
  assert.equal((await approve(admin,expired)).error?.code,"42501");
  const recycled=randomUUID();reserve(ids[2],recycled);expect(await approve(admin,recycled));
  sql("DELETE FROM public.users WHERE id="+q(ids[2])+"; INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(ids[2])+",'','관리자',false,'OFF','replacement');");
  assert.equal(state(recycled),"invalidated");
  assert.equal((await confirm(client,recycled)).error?.code,"42501");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links WHERE legacy_user_id IN ("+ids.map(q).join(",")+");"),"1");
  const replacement=await require("./local-supabase-admin-lost-mfa-check.cjs").checkLostMfa({api,anonKey,service,admin,worker,client,sql,expect,options,totp,target:ids[0],authId,factor});
  // Removing the only verified factor must not grant password-only access.
  const staleToken=expect(await client.auth.getSession()).session.access_token;
  expect(await client.auth.mfa.unenroll({factorId:replacement.id}));
  const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+staleToken}}});
  const p=await stale.rpc("amimaper_auth_profile");assert(p.error||p.data.length===0);
  assert((await stale.storage.from("excels").download("old.xlsx")).error);
  console.log("PASS actual removed administrator TOTP denies retained token business access");
  console.log("PASS actual additional administrator owner reservation, existing administrator MFA approval, target MFA confirmation, expired and recycled reservation denial");
 }finally{
  await client.auth.signOut({scope:"local"});
  sql("DELETE FROM public.users WHERE id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.auth_admin_enrollment WHERE target_id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.admin_first_login_recovery_approvals WHERE target_id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.first_login_recoveries WHERE target_id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.admin_mfa_recovery_jobs WHERE target_id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.admin_handoff_reissues WHERE target_id IN ("+ids.map(q).join(",")+"); DELETE FROM amimaper_private.credential_handoff_journal WHERE target_id IN ("+ids.map(q).join(",")+");");
  if(authId)expect(await service.auth.admin.deleteUser(authId));
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),baseline);
 }
}
module.exports={checkAdditionalAdmin};
