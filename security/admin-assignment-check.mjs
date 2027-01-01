import assert from "node:assert/strict";
import {createAdminAssignmentPreview} from "../src/admin-assignment-preview.js";
let role="관리자",level="aal1",deny=false,attempts=[],identity="auth-admin",file="";
const client={auth:{getUser:async()=>({data:{user:{id:identity}}}),mfa:{
 getAuthenticatorAssuranceLevel:async()=>({data:{currentLevel:level}}),
 listFactors:async()=>({data:{totp:[{id:"verified",status:"verified"},{id:"unverified",status:"unverified"}]}}),
 challengeAndVerify:async({factorId,code})=>{assert.equal(factorId,"verified");if(code!=="123456")return {error:Error("bad")};level="aal2";return {error:null};}
}},rpc:async(name,args)=>{
 if(name==="amimaper_auth_profile")return {data:[{id:"admin",worker_type:role,data_file:file}]};
 assert.equal(name,"amimaper_admin_assign_file");attempts.push(args);return deny?{error:Error("Denied")}:{data:args.p_file};
}};
const expected={id:"admin",worker_type:"관리자",data_file:"",auth_user_id:"auth-admin"};
const api=createAdminAssignmentPreview(client,expected);
assert.equal(await api.ready(),false);assert.deepEqual(await api.factors(),[{id:"verified",name:"인증 앱"}]);
await assert.rejects(api.assign("worker","a.xlsx","b.xlsx"),/MFA/);assert.equal(attempts.length,0);
await assert.rejects(api.unlock("unverified","123456"),/Invalid/);
await assert.rejects(api.unlock("verified","000000"),/failed/);
await api.unlock("verified","123456");assert(await api.ready());
assert.equal(await api.assign("worker","a.xlsx",""),"");
assert.deepEqual(attempts[0],{p_target:"worker",p_expected:"a.xlsx",p_file:""});
deny=true;await assert.rejects(api.assign("worker","","b.xlsx"),/Denied/);
role="모뎀작업자";file="a.xlsx";await assert.rejects(api.assign("worker","","b.xlsx"));assert.equal(attempts.length,2);
role="관리자";file="";identity="other";await assert.rejects(api.assign("worker","","b.xlsx"));assert.equal(attempts.length,2);
console.log("PASS admin MFA assignment adapter no fallback");
