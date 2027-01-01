// Real local Auth rotation of an expired, not-started worker credential.
// Synthetic data only; no password or claim-code logging.
const assert=require("node:assert/strict");
const {randomBytes,randomUUID}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {provisionLocalWorker}=require("./auth-provision-local-candidate.cjs");
const {createAuditedAdminHandoff}=require("./credential-handoff-audited-local.cjs");
const {localHandoffJournal}=require("./local-supabase-audited-admin-handoff-check.cjs");
const {completeFirstLogin}=require("./local-supabase-first-login-check.cjs");
async function checkUnclaimedReissue({api,anonKey,service,admin,sql,expect,options,target}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");assert.equal(api,"http://127.0.0.1:54321");
 const {signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const client=createClient(api,anonKey,options),probe=createClient(api,anonKey,options);
 const oldJournal=localHandoffJournal(sql,"worker_provision"),newJournal=localHandoffJournal(sql,"worker_reissue");
 const expired=createAuditedAdminHandoff({api,ttlMs:250,journal:oldJournal}),replacement=createAuditedAdminHandoff({api,journal:newJournal});
 try{
  // Test deliberately retains the synthetic original password to prove it
  // still works after handoff expiry, then fails after actual Auth rotation.
  const issued=await provisionLocalWorker({api,caller:admin,service},{target,operationId:randomUUID()});
  const descriptor=await expired.issue({...issued,target,purpose:"worker_provision"});
  await new Promise(r=>setTimeout(r,350));
  assert.equal(expired.audit()[0].state,"expired");
  await assert.rejects(expired.claim({...descriptor,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
  assert.equal(await oldJournal.retire({operationId:issued.operationId}),true);
  assert.equal(sql("SELECT state FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(issued.operationId)+";"),"expired");
  expect(await signInWithLegacyIdPreview(client,target,issued.password));
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
  assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error?.code,"42501");
  const oldSession=expect(await client.auth.getSession()).session;
  const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+oldSession.access_token}}});
  const id=issued.authId,op=randomUUID();
  const version=()=>sql("SELECT coalesce(reissued_at,issued_at)::text FROM amimaper_private.first_login_jobs WHERE auth_user_id="+q(id)+";");
  const previous=version();
  const reserve=(v=previous,o=op,review=true)=>"amimaper_private.reserve_unclaimed_first_login_reissue("+q(id)+","+q(v)+"::timestamptz,"+q(o)+","+review+")";
  const finish="amimaper_private.finish_unclaimed_first_login_reissue("+q(id)+","+q(op)+")";
  const deny=(expr,code)=>sql(setup+"DO $fixture$ BEGIN PERFORM "+expr+"; RAISE EXCEPTION 'Unexpected reissue'; EXCEPTION WHEN SQLSTATE '"+code+"' THEN NULL; END $fixture$;");
  for(const role of ["anon","authenticated","authenticator","service_role"]){
   for(const sig of ["reserve_unclaimed_first_login_reissue(uuid,timestamptz,uuid,boolean)","finish_unclaimed_first_login_reissue(uuid,uuid)"])
    assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
   assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.first_login_reissues','SELECT');"),"f");
  }
  deny(reserve(previous,op,false),"42501");deny(reserve("2000-01-01T00:00:00Z"),"55000");
  assert.equal(sql(setup+"SELECT "+reserve()+";"),"t");
  deny(reserve(),"55000");deny(finish,"55000");
  deny("amimaper_private.reserve_first_login_recovery("+[id,op,randomUUID()].map(q).join(",")+",true)","55000");
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
  assert((await service.rpc("amimaper_finish_first_login_change",{p_operation:op,p_auth_user:id})).error);
  // Only rotate after the previous handoff is retired and owner reservation
  // is confirmed. Any failure leaves the first-login gate pending review.
  const temp=randomBytes(24).toString("hex"),u=expect(await service.auth.admin.getUserById(id)).user;
  const updated=expect(await service.auth.admin.updateUserById(id,{password:temp,app_metadata:{...u.app_metadata,amimaper_unclaimed_first_login_reissue:op}})).user;
  assert.equal(updated.id,id);assert.equal(updated.app_metadata.amimaper_unclaimed_first_login_reissue,op);
  assert((await signInWithLegacyIdPreview(probe,target,issued.password)).error);
  expect(await signInWithLegacyIdPreview(probe,target,temp));
  assert.equal(expect(await probe.rpc("amimaper_login_gate")),"review_required");
  assert((await probe.storage.from("excels").download("old.xlsx")).error);
  assert.equal(sql(setup+"SELECT "+finish+";"),"t");
  assert.notEqual(version(),previous);
  deny(finish,"55000");deny(reserve(previous,randomUUID()),"55000");deny(reserve(version(),op),"55000");
  // Both pre-rotation and during-rotation sessions remain unable to use
  // the first-login operation. Only post-confirmation fresh login can.
  assert.equal(expect(await probe.rpc("amimaper_login_gate")),"unavailable");
  assert((await probe.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
  const gate=await stale.rpc("amimaper_login_gate");assert(gate.error||gate.data==="unavailable");
  assert((await stale.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error);
  await probe.auth.signOut({scope:"local"});
  expect(await signInWithLegacyIdPreview(client,target,temp));
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"review_required");
  assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:randomUUID()})).error?.code,"42501");
  assert.equal(await oldJournal.consume({operationId:issued.operationId,authId:id,target}),false);
  const fresh=await replacement.issue({operationId:op,authId:id,target,password:temp,purpose:"worker_reissue"});
  const received=await replacement.claim({...fresh,recipientVerified:true});
  await assert.rejects(replacement.claim({...fresh,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
  assert.equal(sql("SELECT state FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(op)+";"),"consumed");
  expect(await signInWithLegacyIdPreview(client,target,received));
  assert.equal(expect(await client.rpc("amimaper_login_gate")),"password_change_required");
  assert.equal((await client.rpc("amimaper_begin_first_login_change",{p_operation:op})).error?.code,"55000");
  await completeFirstLogin({api,anonKey,service,client,sql,expect,options,target,initialPassword:received,workbook:true});
  deny(reserve(version(),randomUUID()),"55000");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_reissues WHERE operation_id="+q(op)+" AND finished_at IS NOT NULL AND new_version>previous_version;"),"1");
  console.log("PASS real expired handoff worker reissue, old password denial, pending rotation gate, stale session and operation denial, fresh handoff and assigned workbook");
 }finally{expired.close();replacement.close();await client.auth.signOut({scope:"local"});await probe.auth.signOut({scope:"local"});}
}
module.exports={checkUnclaimedReissue};
