import {verifiedActiveMapProfile} from "./auth-map-profile.js";
export async function stageAdminWorkbook(client,expected,file,operationId){
 if(!file||typeof file.name!=="string"||!/\.xlsx$/i.test(file.name)||!Number.isSafeInteger(file.size)||file.size<1||file.size>52428800)throw Error("Invalid workbook");
 const name=file.name.trim().replace(/[^\w.\-가-힣]+/g,"_");
 if(!/^[\w.\-가-힣]+\.xlsx$/i.test(name)||/^geoCache_/i.test(name)||new TextEncoder().encode(name).length>240)throw Error("Invalid workbook name");
 if(typeof operationId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operationId))throw Error("Invalid operation");
 async function verify(){
  const p=await verifiedActiveMapProfile(client,expected);
  if(p.worker_type!=="관리자")throw Error("Administrator required");
  const {data,error}=await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if(error||data?.currentLevel!=="aal2")throw Error("MFA required");
 }
 await verify();
 const path="incoming/secure/"+operationId+".xlsx";
 const reservation=await client.rpc("amimaper_reserve_upload_stage",{p_operation:operationId,p_file:name,p_bytes:file.size});
 if(reservation.error||reservation.data!==path)throw Error("Upload reservation unconfirmed");
 await verify();
 const uploaded=await client.storage.from("excels").upload(path,file,{upsert:false,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",cacheControl:"0"});
 if(uploaded.error||uploaded.data?.path!==path)throw Error("Upload unconfirmed");
 await verify();
 const result=await client.rpc("amimaper_confirm_upload_stage",{p_operation:operationId});
 if(result.error||result.data!=="staged")throw Error("Stage unconfirmed");
 await verify();
 return {operationId,path,name};
}

// Read-only progress: no processing, claim, source or credential data returned.
export async function readAdminUploadProgress(client,expected,operationId){
 if(typeof operationId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operationId))throw Error("Invalid operation");
 async function verify(){
  const p=await verifiedActiveMapProfile(client,expected);
  const {data,error}=await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if(p.worker_type!=="관리자"||error||data?.currentLevel!=="aal2")throw Error("MFA required");
 }
 await verify();
 const {data,error}=await client.rpc("amimaper_upload_batch_progress",{p_operation:operationId});
 if(error||!data||!Number.isSafeInteger(data.processed)||!Number.isSafeInteger(data.total)||data.processed<0||data.total>100000||data.processed>data.total||!["queued","processing","batches_complete","prepared","needs_review"].includes(data.status)||(["batches_complete","prepared"].includes(data.status)&&data.processed!==data.total))throw Error("Progress unavailable");
 await verify();
 return {processed:data.processed,total:data.total,status:data.status};
}
