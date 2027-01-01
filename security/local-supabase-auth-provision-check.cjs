// Real local Auth/REST provisioning, synthetic identities only.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {provisionLocalWorker}=require("./auth-provision-local-candidate.cjs");
const {provisionLocalWorkerForHandoff}=require("./credential-handoff-local.cjs");
const {createAuditedAdminHandoff}=require("./credential-handoff-audited-local.cjs");
const {auditedAdminDelivery,localHandoffJournal}=require("./local-supabase-audited-admin-handoff-check.cjs");
async function checkProvision({api,anonKey,service,admin,worker,sql,expect,options}){
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const ids=["fixture-provision-ok","fixture-provision-fail","fixture-provision-collision","fixture-provision-rename","fixture-provision-unknown","fixture-provision-password-fail","fixture-provision-unclaimed"];
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const names=ids.map(q).join(",");
 const baseline=sql("SELECT count(*) FROM amimaper_private.auth_links;");
 const client=createClient(api,anonKey,options),anon=createClient(api,anonKey,options);
 const handoff=createAuditedAdminHandoff({api,journal:localHandoffJournal(sql,"worker_provision")});
 const provision=(target,operationId=randomUUID(),svc=service,caller=admin)=>provisionLocalWorker({api,caller,service:svc},{target,operationId});
 const state=op=>sql("SELECT state FROM amimaper_private.auth_provision_jobs WHERE operation_id="+q(op)+";");
 const create=async(target,op,password)=>expect(await service.auth.admin.createUser({email:await legacyIdPreviewEmail(target),password,email_confirm:true,app_metadata:{amimaper_provision_operation:op}})).user;
 const verifyDenied=async target=>assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
 try{
  for(const id of ids)sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(id)+",'old.xlsx',"+q(id.endsWith("unknown")?"unsupported":"모뎀작업자")+",false,'OFF','legacy-fixture-only');");
  const denied={p_target:ids[0],p_operation:randomUUID()};
  assert((await anon.rpc("amimaper_reserve_auth_provision",denied)).error);
  assert.equal((await worker.rpc("amimaper_reserve_auth_provision",denied)).error?.code,"42501");
  assert.equal((await admin.rpc("amimaper_reserve_auth_provision",{p_target:"fixture-admin",p_operation:randomUUID()})).error?.code,"42501");
  assert.equal((await admin.rpc("amimaper_reserve_auth_provision",{p_target:ids[4],p_operation:randomUUID()})).error?.code,"42501");
  assert.equal((await admin.rpc("amimaper_finish_auth_provision",{p_operation:randomUUID(),p_auth_user:randomUUID()})).error?.code,"42501");
  const ok=await provisionLocalWorkerForHandoff({api,caller:admin,service,handoff},{target:ids[0],operationId:randomUUID()});
  assert.equal(state(ok.operationId),"linked");assert(!("password" in ok));
  await assert.rejects(handoff.claim({...ok,recipientVerified:false}),/HANDOFF_UNAVAILABLE/);
  await assert.rejects(handoff.claim({...ok,target:ids[1],recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
  const initialPassword=await handoff.claim({...ok,recipientVerified:true});
  await assert.rejects(handoff.claim({...ok,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
  assert.equal(sql("SELECT state FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(ok.operationId)+";"),"consumed");
  assert.equal(handoff.audit()[0].state,"consumed");
  assert(!JSON.stringify(handoff.audit()).includes(initialPassword));
  assert(!JSON.stringify(handoff.audit()).includes(ok.claimCode));
  expect(await signInWithLegacyIdPreview(client,ids[0],initialPassword));
  await require("./local-supabase-first-login-check.cjs").completeFirstLogin({api,anonKey,service,client,sql,expect,options,target:ids[0],initialPassword,workbook:true});
  console.log("PASS real MFA worker issuance through one-time credential handoff and forced fresh password login");
  assert.equal(expect(await client.rpc("amimaper_auth_profile"))[0].id,ids[0]);
  expect(await client.storage.from("excels").download("old.xlsx"));
  await assert.rejects(provision(ids[0]),/PROVISION_RESERVATION_NOT_CONFIRMED/);
  assert((await signInWithLegacyIdPreview(client,ids[0],"legacy-fixture-only")).error);
  await client.auth.signOut({scope:"local"});
  await require("./local-supabase-unclaimed-reissue-check.cjs").checkUnclaimedReissue({api,anonKey,service,admin,sql,expect,options,target:ids[6]});
  const pending=await provision(ids[5]);
  expect(await signInWithLegacyIdPreview(client,ids[5],pending.password));
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
  assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error?.code,"42501");
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  const delivered=await auditedAdminDelivery({api,sql,operationId:pending.operationId,authId:pending.authId,target:ids[5],password:pending.password,purpose:"worker_provision"});
  assert.equal(delivered,pending.password);
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"password_change_required");
  console.log("PASS worker with leaked initial password cannot start without durable audit");
  const {changeInitialPassword}=require("./auth-first-login-local-candidate.cjs");
  const badOp=randomUUID(),newPassword="New-"+randomBytes(20).toString("hex")+"!a9";
  const uncertain={auth:service.auth,rpc:async()=>({error:{code:"fixture-failure"}})};
  await assert.rejects(changeInitialPassword({api,caller:client,service:uncertain},{password:newPassword,operationId:badOp}),/FIRST_LOGIN_PENDING_REVIEW/);
  expect(await signInWithLegacyIdPreview(client,ids[5],newPassword));
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert((await client.storage.from("excels").download("old.xlsx")).error);
  await assert.rejects(changeInitialPassword({api,caller:client,service},{password:newPassword+"x",operationId:randomUUID()}),/FIRST_LOGIN_RESERVATION_NOT_CONFIRMED/);
  assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_jobs WHERE operation_id="+q(badOp)+" AND completed_at IS NULL;"),"1");
  console.log("PASS first-login uncertain completion remains blocked after new password login");
  await require("./local-supabase-first-login-recovery-check.cjs").checkFirstLoginRecovery({api,anonKey,service,client,sql,expect,options,target:ids[5],authId:pending.authId,previous:badOp,oldPassword:newPassword});
  await client.auth.signOut({scope:"local"});
  const failed=randomUUID();let created;
  const failService={auth:{admin:{createUser:async args=>{const r=await service.auth.admin.createUser(args);created=r.data?.user;return r;}}},rpc:async()=>({error:{code:"fixture-failure"}})};
  await assert.rejects(provisionLocalWorkerForHandoff({api,caller:admin,service:failService,handoff},{target:ids[1],operationId:failed}),/PROVISION_PENDING_REVIEW/);
  assert(!handoff.audit().some(r=>r.operationId===failed));
  assert.equal(sql("SELECT count(*) FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(failed)+";"),"0");
  assert(created?.id);assert.equal(state(failed),"pending");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links WHERE legacy_user_id="+q(ids[1])+";"),"0");
  await assert.rejects(provision(ids[1]),/PROVISION_RESERVATION_NOT_CONFIRMED/);
  // A pre-existing email must not be adopted by a new operation.
  const collisionPassword=randomBytes(24).toString("hex"),collisionOp=randomUUID();
  const existing=await create(ids[2],randomUUID(),collisionPassword);
  await assert.rejects(provision(ids[2],collisionOp),/PROVISION_PENDING_REVIEW/);
  assert.equal(state(collisionOp),"pending");
  assert.equal((await service.rpc("amimaper_finish_auth_provision",{p_operation:collisionOp,p_auth_user:existing.id})).error?.code,"42501");
  expect(await signInWithLegacyIdPreview(client,ids[2],collisionPassword));await verifyDenied(ids[2]);
  assert((await client.storage.from("excels").download("old.xlsx")).error);
  await client.auth.signOut({scope:"local"});
  // An in-flight reservation must not attach to a recycled legacy identity.
  const renameOp=randomUUID(),renamePassword=randomBytes(24).toString("hex");
  expect(await admin.rpc("amimaper_reserve_auth_provision",{p_target:ids[3],p_operation:renameOp}));
  const old=await create(ids[3],renameOp,renamePassword);
  sql("DELETE FROM public.users WHERE id="+q(ids[3])+"; INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(ids[3])+",'old.xlsx','모뎀작업자',false,'OFF','replacement');");
  assert.equal(state(renameOp),"invalidated");
  assert((await service.rpc("amimaper_finish_auth_provision",{p_operation:renameOp,p_auth_user:old.id})).error);
  expect(await signInWithLegacyIdPreview(client,ids[3],renamePassword));await verifyDenied(ids[3]);
  assert((await client.storage.from("excels").download("old.xlsx")).error);
  console.log("PASS real MFA worker provisioning, duplicate and existing alias denial, uncertain creation pending review and recycled identity denial");
 }finally{
  handoff.close();
  await client.auth.signOut({scope:"local"});
  sql("DELETE FROM public.users WHERE id IN ("+names+"); DELETE FROM amimaper_private.auth_provision_jobs WHERE target_id IN ("+names+"); DELETE FROM amimaper_private.first_login_recoveries WHERE target_id IN ("+names+"); DELETE FROM amimaper_private.first_login_reissues WHERE target_id IN ("+names+"); DELETE FROM amimaper_private.credential_handoff_journal WHERE target_id IN ("+names+");");
  for(const id of ids){
   const alias=await legacyIdPreviewEmail(id);
   const authId=sql("SELECT id FROM auth.users WHERE email="+q(alias)+";");
   if(authId)expect(await service.auth.admin.deleteUser(authId));
  }
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),baseline);
 }
}
module.exports={checkProvision};
