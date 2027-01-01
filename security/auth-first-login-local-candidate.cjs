// Local trusted server candidate, never bundle in browser.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function changeInitialPassword({api,caller,service},{password,operationId}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=="true"||api!=="http://127.0.0.1:54321")throw Error("ISOLATED_ONLY");
 // All candidate initial passwords are 48 hex characters. Exclude that
 // format entirely so the issued password cannot be selected again.
 // Cap UTF-8 bytes below the bcrypt limit; no logging or persistence.
 if(typeof password!=="string"||password.length<16||Buffer.byteLength(password)>64||/^[0-9a-f]{48}$/i.test(password)||!uuid.test(operationId))throw Error("INVALID_NEW_PASSWORD");
 let authId;
 try{
  const verified=await caller.auth.getUser();
  if(verified.error||!uuid.test(verified.data?.user?.id))throw Error();
  const r=await caller.rpc("amimaper_begin_first_login_change",{p_operation:operationId});
  if(r.error||r.data!==verified.data.user.id)throw Error();
  authId=r.data;
 }catch{throw Error("FIRST_LOGIN_RESERVATION_NOT_CONFIRMED");}
 try{
  const r=await service.auth.admin.updateUserById(authId,{password});
  if(r.error||r.data?.user?.id!==authId)throw Error();
  const done=await service.rpc("amimaper_finish_first_login_change",{p_operation:operationId,p_auth_user:authId});
  if(done.error||done.data!==true)throw Error();
  return {ok:true,operationId};
 }catch{throw Error("FIRST_LOGIN_PENDING_REVIEW");}
}
module.exports={changeInitialPassword};
