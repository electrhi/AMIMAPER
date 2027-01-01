// Trusted isolated operator adapter; no public endpoint or DB owner key in UI.
const {createCredentialHandoff}=require("./credential-handoff-local.cjs");
function createAuditedAdminHandoff({api,journal,ttlMs=600000}){
 const inner=createCredentialHandoff({api,ttlMs});
 if(!journal||typeof journal.issue!=="function"||typeof journal.consume!=="function"||typeof journal.retire!=="function")throw Error("INVALID_JOURNAL");
 async function issue({operationId,authId,target,password,purpose}){
  if(!["admin_bootstrap","admin_enrollment","worker_provision","worker_reissue","worker_recovery","admin_first_login_recovery","admin_mfa_recovery"].includes(purpose))throw Error("INVALID_PURPOSE");
  const descriptor=inner.issue({operationId,authId,target,password});
  try{
   if(await journal.issue({operationId,authId,target,purpose,ttlMs})!==true)throw Error();
   return descriptor;
  }catch{inner.cancel(operationId);throw Error("HANDOFF_PENDING_REVIEW");}
 }
 async function claim(args){
  // In-memory synchronous one-time consumption first, then durable CAS.
  // If the database outcome is uncertain, do not return the secret or retry.
  const password=inner.claim(args);
  const {operationId,authId,target}=args;
  try{
   if(await journal.consume({operationId,authId,target})!==true)throw Error();
   return password;
  }catch{throw Error("HANDOFF_PENDING_REVIEW");}
 }
 async function cancel(operationId){
  if(!inner.cancel(operationId))return false;
  if(await journal.retire({operationId})!==true)throw Error("HANDOFF_PENDING_REVIEW");
  return true;
 }
 return Object.freeze({assertAvailable:inner.assertAvailable,issue,claim,cancel,audit:inner.audit,close:()=>inner.close()});
}
module.exports={createAuditedAdminHandoff};
