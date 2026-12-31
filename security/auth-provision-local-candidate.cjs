// Server-only local provisioning candidate. No endpoint or credential logging.
// Caller is an already authenticated MFA administrator. An operator must
// independently verify ownership and approve the exact target before calling.
const {randomBytes}=require("node:crypto");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function provisionLocalWorker({api,caller,service},{target,operationId}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=="true"||api!=="http://127.0.0.1:54321")throw Error("ISOLATED_ONLY");
 if(typeof target!=="string"||!uuid.test(operationId))throw Error("INVALID_REQUEST");
 const {legacyIdPreviewEmail}=await import("../src/auth-login-id.js");
 const expected=await legacyIdPreviewEmail(target);
 if(target!==target.trim())throw Error("INVALID_TARGET");
 let alias;
 try{
  const verified=await caller.auth.getUser();
  if(verified.error||!verified.data?.user?.id)throw Error();
  const r=await caller.rpc("amimaper_reserve_auth_provision",{p_target:target,p_operation:operationId});
  if(r.error||r.data!==expected)throw Error();
  alias=r.data;
 }catch{throw Error("PROVISION_RESERVATION_NOT_CONFIRMED");}
 // Never reuse a legacy password. Do not retry or adopt an existing Auth user
 // on any uncertain outcome. Pending reservations require trusted review.
 try{
  const password=randomBytes(24).toString("hex");
  const created=await service.auth.admin.createUser({email:alias,password,email_confirm:true,app_metadata:{amimaper_provision_operation:operationId}});
  const user=created.data?.user;
  if(created.error||!uuid.test(user?.id)||user.email!==alias||user.app_metadata?.amimaper_provision_operation!==operationId)throw Error();
  const finished=await service.rpc("amimaper_finish_auth_provision",{p_operation:operationId,p_auth_user:user.id});
  if(finished.error||finished.data!==true)throw Error();
  // Secret is returned only to trusted local caller, never logged or persisted.
  return {operationId,authId:user.id,password};
 }catch{throw Error("PROVISION_PENDING_REVIEW");}
}
module.exports={provisionLocalWorker};
