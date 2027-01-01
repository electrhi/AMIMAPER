import assert from "node:assert/strict";
import {stageAdminWorkbook} from "../src/admin-upload-preview.js";
const op="30000000-0000-0000-0000-000000000001",path="incoming/secure/"+op+".xlsx",id="fixture-admin";
const file={name:"가상.xlsx",size:100};
let role="관리자",level="aal2",calls=[],badPath=false,fail=false;
const client={auth:{getUser:async()=>({data:{user:{id}}}),mfa:{getAuthenticatorAssuranceLevel:async()=>({data:{currentLevel:level}})}},rpc:async(name,args)=>{
 if(name==="amimaper_auth_profile")return {data:[{id,data_file:"",worker_type:role}]};
 calls.push([name,args]);return {data:name.includes("reserve")?(badPath?"root.xlsx":path):"staged"};
},storage:{from:bucket=>({upload:async(p,f,options)=>{calls.push(["upload",bucket,p,options.upsert]);return fail?{error:Error("denied")}:{data:{path:p}};}})}};
const run=()=>stageAdminWorkbook(client,null,file,op);
level="aal1";await assert.rejects(run(),/MFA/);assert.equal(calls.length,0);
level="aal2";badPath=true;await assert.rejects(run(),/reservation/);assert.equal(calls.length,1);
badPath=false;calls=[];fail=true;await assert.rejects(run(),/Upload unconfirmed/);assert.equal(calls.length,2);
fail=false;calls=[];assert.deepEqual(await run(),{operationId:op,path,name:"가상.xlsx"});
assert.deepEqual(calls,[["amimaper_reserve_upload_stage",{p_operation:op,p_file:"가상.xlsx",p_bytes:100}],["upload","excels",path,false],["amimaper_confirm_upload_stage",{p_operation:op}]]);
await assert.rejects(stageAdminWorkbook(client,null,{name:"test.xlsx",size:52428801},op),/Invalid/);
console.log("PASS staged upload client: MFA, exact path, no upsert and server acknowledgment");
