// Synthetic SQL owner adapter. SQL receives only non-secret metadata.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {createAuditedAdminHandoff}=require("./credential-handoff-audited-local.cjs");
function localHandoffJournal(sql,purpose){
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'",setup="SET amimaper.reviewed_cutover='approved-isolated-test'; ";
 const kind=purpose.startsWith("worker_")?"worker":["admin_first_login_recovery","admin_mfa_recovery"].includes(purpose)?"admin_recovery":"admin";
 return {
  issue:async a=>sql(setup+"SELECT amimaper_private.record_"+kind+"_handoff("+[a.operationId,a.authId,a.target,a.purpose].map(q).join(",")+","+a.ttlMs+");")==="t",
  consume:async a=>sql(setup+"SELECT amimaper_private.consume_"+kind+"_handoff("+[a.operationId,a.authId,a.target].map(q).join(",")+");")==="t",
  retire:async a=>sql(setup+"SELECT amimaper_private.retire_admin_handoff("+q(a.operationId)+");")==="t"
 };
}
async function auditedAdminDelivery({api,sql,operationId,authId,target,password,purpose,rotate} ){
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const journal=localHandoffJournal(sql,purpose);
 const h=createAuditedAdminHandoff({api,journal});
 try{
  for(const role of ["anon","authenticated","service_role","authenticator"]){
   assert.equal(sql("SELECT has_table_privilege("+q(role)+",'amimaper_private.credential_handoff_journal','SELECT') OR has_table_privilege("+q(role)+",'amimaper_private.credential_handoff_journal','INSERT') OR has_table_privilege("+q(role)+",'amimaper_private.credential_handoff_journal','UPDATE');"),"f");
   for(const sig of ["record_admin_handoff(uuid,uuid,text,text,integer)","consume_admin_handoff(uuid,uuid,text)","retire_admin_handoff(uuid)","admin_handoff_identity(uuid,uuid,text,text)","record_worker_handoff(uuid,uuid,text,text,integer)","consume_worker_handoff(uuid,uuid,text)","worker_handoff_identity(uuid,uuid,text,text)","track_worker_handoff_version()","admin_recovery_handoff_identity(uuid,uuid,text,text)","record_admin_recovery_handoff(uuid,uuid,text,text,integer)","consume_admin_recovery_handoff(uuid,uuid,text)"])
    assert.equal(sql("SELECT has_function_privilege("+q(role)+",'amimaper_private."+sig+"','EXECUTE');"),"f");
  }
  if(rotate){
   // Issue original descriptor, deliberately cancel without disclosure.
   const old=await h.issue({operationId,authId,target,password,purpose});
   await rotate.beforeRetire(old);
   assert.equal(await h.cancel(operationId),true);
   await assert.rejects(h.claim({...old,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
   const next=await rotate.reissue({operationId,authId,target,password,purpose});
   operationId=next.operationId;password=next.password;
  }
  const descriptor=await h.issue({operationId,authId,target,password,purpose});
  assert(!("password" in descriptor));
  await assert.rejects(h.claim({...descriptor,recipientVerified:false}),/HANDOFF_UNAVAILABLE/);
  await assert.rejects(h.claim({...descriptor,target:"wrong-fixture",recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
  assert.equal(await journal.consume({operationId,authId:randomUUID(),target}),false);
  const results=await Promise.allSettled(Array.from({length:16},()=>h.claim({...descriptor,recipientVerified:true})));
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  const delivered=results.find(x=>x.status==="fulfilled").value;
  assert.equal(delivered,password);
  assert.equal(await journal.consume({operationId,authId,target}),false);
  assert.equal(await journal.retire({operationId}),false);
  const row=JSON.parse(sql("SELECT row_to_json(j) FROM amimaper_private.credential_handoff_journal j WHERE operation_id="+q(operationId)+";"));
  assert.equal(row.state,"consumed");assert(row.ended_at&&row.ended_by);assert.equal(row.purpose,purpose);
  assert(!JSON.stringify(row).includes(password));assert(!JSON.stringify(row).includes(descriptor.claimCode));
  console.log("PASS durable "+purpose+" credential handoff, 16 simultaneous claims, private audit and replay denial");
  return delivered;
 }finally{h.close();}
}
module.exports={auditedAdminDelivery,localHandoffJournal};
