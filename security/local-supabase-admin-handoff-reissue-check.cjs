// Real pre-link administrator credential rotation. Synthetic identities only.
const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {auditedAdminDelivery}=require("./local-supabase-audited-admin-handoff-check.cjs");
async function checkAdminHandoffReissue({api,anonKey,service,sql,expect,options,totp,operationId,authId,target,password,purpose,confirm}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");assert.equal(api,"http://127.0.0.1:54321");
 const {signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'",setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const old=createClient(api,anonKey,options),probe=createClient(api,anonKey,options),next=randomUUID();
 const reserve=(review=true,op=next)=>"amimaper_private.reserve_admin_handoff_reissue("+[operationId,authId,op].map(q).join(",")+","+review+")";
 const finish="amimaper_private.finish_admin_handoff_reissue("+q(next)+","+q(authId)+")";
 const deny=(expr,code)=>sql(setup+"DO $fixture$ BEGIN PERFORM "+expr+"; RAISE EXCEPTION 'Unexpected rotation'; EXCEPTION WHEN SQLSTATE '"+code+"' THEN NULL; END $fixture$;");
 let oldFactor,stale;
 const verify=async(c,f)=>{if(Date.now()%30000>27000)await new Promise(r=>setTimeout(r,31000-Date.now()%30000));expect(await c.auth.mfa.challengeAndVerify({factorId:f.id,code:totp(f.totp.secret)}));};
 try{
  for(const role of ["anon","authenticated","service_role","authenticator"]){
   assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.admin_handoff_reissues','SELECT');"),"f");
   for(const sig of ["reserve_admin_handoff_reissue(uuid,uuid,uuid,boolean)","finish_admin_handoff_reissue(uuid,uuid)","admin_handoff_reserved_identity(uuid,uuid,text,text)"])
    assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
  }
  const delivered=await auditedAdminDelivery({api,sql,operationId,authId,target,password,purpose,rotate:{
   beforeRetire:async()=>{
    deny(reserve(false),"42501");deny(reserve(),"55000");
    // Deliberately simulate a disclosed old credential and verified factor.
    expect(await signInWithLegacyIdPreview(old,target,password));
    oldFactor=expect(await old.auth.mfa.enroll({factorType:"totp",friendlyName:"old-delivery-fixture"}));
    await verify(old,oldFactor);
    const t=expect(await old.auth.getSession()).session.access_token;
    stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+t}}});
    assert.equal((await confirm(stale,operationId)).error?.code,"42501");
    assert.deepEqual(expect(await stale.rpc("amimaper_auth_profile")),[]);
   },
   reissue:async()=>{
    assert.equal(sql(setup+"SELECT "+reserve()+";"),"t");deny(reserve(),"55000");
    assert.equal((await confirm(stale,operationId)).error?.code,"42501");
    deny(finish,"55000");
    const fresh=randomBytes(24).toString("hex"),u=expect(await service.auth.admin.getUserById(authId)).user;
    expect(await service.auth.admin.updateUserById(authId,{password:fresh,app_metadata:{...u.app_metadata,amimaper_admin_handoff_reissue:next}}));
    deny(finish,"55000"); // old factor still exists
    expect(await service.auth.admin.mfa.deleteFactor({id:oldFactor.id,userId:authId}));
    assert((await signInWithLegacyIdPreview(probe,target,password)).error);
    expect(await signInWithLegacyIdPreview(probe,target,fresh)); // before ready fence
    assert.equal(sql(setup+"SELECT "+finish+";"),"t");deny(finish,"55000");
    const preReadyFactor=expect(await probe.auth.mfa.enroll({factorType:"totp",friendlyName:"pre-ready-session-fixture"}));
    await verify(probe,preReadyFactor);
    assert.equal((await confirm(probe,operationId)).error?.code,"42501");
    expect(await service.auth.admin.mfa.deleteFactor({id:preReadyFactor.id,userId:authId}));
    return {operationId:next,password:fresh};
   }
  }});
  assert.equal(sql("SELECT count(*) FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(operationId)+" AND state='cancelled';"),"1");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.credential_handoff_journal WHERE operation_id="+q(next)+" AND state='consumed';"),"1");
  assert.equal(sql("SELECT count(*) FROM amimaper_private.admin_handoff_reissues WHERE operation_id="+q(next)+" AND state='ready';"),"1");
  assert((await confirm(stale,operationId)).error);
  assert((await signInWithLegacyIdPreview(old,target,password)).error);
  // Re-verify an MFA factor in the pre-ready session even after the new
  // handoff was consumed: the session timestamp must still reject linkage.
  const wrongSessionFactor=expect(await probe.auth.mfa.enroll({factorType:"totp",friendlyName:"stale-session-fixture"}));
  await verify(probe,wrongSessionFactor);
  assert.equal((await confirm(probe,operationId)).error?.code,"42501");
  expect(await service.auth.admin.mfa.deleteFactor({id:wrongSessionFactor.id,userId:authId}));
  console.log("PASS real "+purpose+" cancelled handoff rotation, retained reservation, stale password/session/factor denial and fresh audited delivery");
  return delivered;
 }finally{await old.auth.signOut({scope:"local"});await probe.auth.signOut({scope:"local"});}
}
module.exports={checkAdminHandoffReissue};
