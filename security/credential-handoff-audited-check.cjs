const assert=require("node:assert/strict");
const {randomUUID,randomBytes}=require("node:crypto");
const {createAuditedAdminHandoff}=require("./credential-handoff-audited-local.cjs");
process.env.AMIMAPER_ISOLATED_STACK_TEST="true";
const api="http://127.0.0.1:54321",sample=()=>({operationId:randomUUID(),authId:randomUUID(),target:"fixture-admin",password:randomBytes(24).toString("hex"),purpose:"admin_bootstrap"});
async function main(){
 let issued=0,consumed=0,retired=0;
 const ok={issue:async a=>{assert.deepEqual(Object.keys(a).sort(),["authId","operationId","purpose","target","ttlMs"]);issued++;return true;},consume:async a=>{assert.deepEqual(Object.keys(a).sort(),["authId","operationId","target"]);consumed++;return true;},retire:async()=>{retired++;return true;}};
 const h=createAuditedAdminHandoff({api,journal:ok});
 try{
  const a=sample(),r=await h.issue(a);assert.equal(issued,1);
  const results=await Promise.allSettled(Array.from({length:16},()=>h.claim({...r,recipientVerified:true})));
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);assert.equal(consumed,1);
  const c=await h.issue(sample());assert.equal(await h.cancel(c.operationId),true);assert.equal(retired,1);
  await assert.rejects(h.claim({...c,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);
 }finally{h.close();}
 for(const mode of ["issue","consume"]){
  const fail=createAuditedAdminHandoff({api,journal:{...ok,[mode]:async()=>{throw Error("fixture journal unavailable");}}});
  try{
   if(mode==="issue")await assert.rejects(fail.issue(sample()),/HANDOFF_PENDING_REVIEW/);
   else{const r=await fail.issue(sample());await assert.rejects(fail.claim({...r,recipientVerified:true}),/HANDOFF_PENDING_REVIEW/);await assert.rejects(fail.claim({...r,recipientVerified:true}),/HANDOFF_UNAVAILABLE/);}
  }finally{fail.close();}
 }
 console.log("PASS audited handoff metadata only, single disclosure, cancellation and journal failure closed");
}
main().catch(e=>{console.error("Audited handoff fixture failed:",e.code||e.name);process.exitCode=1;});
