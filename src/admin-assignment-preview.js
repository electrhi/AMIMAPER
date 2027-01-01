import {verifiedActiveMapProfile} from "./auth-map-profile.js";
export function createAdminAssignmentPreview(client,expected){
 async function verify(){
  const p=await verifiedActiveMapProfile(client,expected);
  if(p.worker_type!=="관리자")throw Error("Administrator required");
 }
 async function assurance(){
  const {data,error}=await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if(error||!data)throw Error("MFA status unavailable");
  return data.currentLevel;
 }
 async function factors(){
  await verify();
  const {data,error}=await client.auth.mfa.listFactors();
  if(error||!data)throw Error("MFA factors unavailable");
  return (data.totp||[]).filter(f=>f.status==="verified").map(({id,friendly_name})=>({id,name:friendly_name||"인증 앱"}));
 }
 async function unlock(factorId,code){
  await verify();
  if(!/^\d{6}$/.test(code)||!(await factors()).some(f=>f.id===factorId))throw Error("Invalid MFA input");
  const {error}=await client.auth.mfa.challengeAndVerify({factorId,code});
  if(error)throw Error("MFA verification failed");
  await verify();
  if(await assurance()!=="aal2")throw Error("MFA required");
 }
 async function assign(target,previous,file){
  await verify();
  if(await assurance()!=="aal2")throw Error("MFA required");
  if(typeof target!=="string"||!target.trim()||typeof file!=="string"||!(previous===null||typeof previous==="string"))throw Error("Invalid assignment");
  const {data,error}=await client.rpc("amimaper_admin_assign_file",{p_target:target,p_expected:previous,p_file:file});
  if(error)throw error;
  if(data!==file)throw Error("Unexpected assignment result");
  await verify();
  return data;
 }
 async function editProfile(target,previous,next){
  await verify();
  if(await assurance()!=="aal2")throw Error("MFA required");
  const keys=["worker_type","can_view_others","Group","category"];
  const pick=p=>Object.fromEntries(keys.map(k=>[k,p[k]??null]));
  const {data,error}=await client.rpc("amimaper_admin_edit_profile",{p_target:target,p_expected:pick(previous),p_next:pick(next)});
  if(error)throw error;
  if(!data||keys.some(k=>data[k]!==next[k]))throw Error("Unexpected profile result");
  await verify();return data;
 }
 async function resetRequest(body){
  await verify();
  if(await assurance()!=="aal2")throw Error("MFA required");
  const {data,error}=await client.functions.invoke("amimaper-password-reset-preview",{body});
  if(error||!data||data.operationId!==body.operationId)throw Error("Reset result unconfirmed");
  await verify();return data;
 }
 async function resetPassword(target,password,operationId){
  if(typeof target!=="string"||!target.trim()||typeof password!=="string"||password.length<16||password.length>128)throw Error("Invalid reset request");
  const data=await resetRequest({action:"reset",target,password,operationId});
  if(data.ok!==true)throw Error("Reset result unconfirmed");
  return data;
 }
 async function resetStatus(operationId){
  const data=await resetRequest({action:"status",operationId});
  if(!["pending_review","completed","not_found"].includes(data.status))throw Error("Invalid reset status");
  return data.status;
 }
 return {factors,unlock,assign,editProfile,resetPassword,resetStatus,async ready(){await verify();return await assurance()==="aal2";}};
}
