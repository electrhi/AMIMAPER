// Review-only server orchestration. Never import into browser code.
// caller must be a per-request, verified-user Supabase client; service is server-only.
// SQL independently enforces caller role, MFA, live session and linked target.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function resetLinkedWorkerPassword({caller,service},{target,password,operationId}) {
 if(typeof target!=="string"||!target.trim()||target.length>256||typeof password!=="string"||password.length<16||password.length>128||!uuid.test(operationId))throw Error("INVALID_RESET_REQUEST");
 let authId;
 try {
  const verified=await caller.auth.getUser();
  if(verified.error||!verified.data?.user?.id)throw Error("Forbidden");
  const result=await caller.rpc("amimaper_begin_password_reset",{p_target:target,p_operation:operationId});
  if(result.error||!uuid.test(result.data)||result.data===verified.data.user.id)throw Error("Denied");
  authId=result.data;
 } catch {throw Error("RESET_NOT_CONFIRMED");}
 // After reservation, any uncertainty leaves the target blocked for review.
 // Never retry automatically or report a successful change based on a timeout.
 try {
  const result=await service.auth.admin.updateUserById(authId,{password});
  if(result.error||result.data?.user?.id!==authId)throw Error("Auth reset not confirmed");
  const completed=await service.rpc("amimaper_finish_password_reset",{p_operation:operationId,p_auth_user:authId});
  if(completed.error||completed.data!==true)throw Error("Completion not confirmed");
  return {ok:true,operationId};
 } catch {throw Error("RESET_PENDING_REVIEW");}
}
