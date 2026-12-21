import assert from "node:assert/strict";
import {createAuthMapProfile} from "../src/auth-map-profile.js";
let calls=[],authenticated=true,denied=false,total=0;
let rows=[{id:"fixture",data_file:"a.xlsx",worker_type:"모뎀작업자",password:"never expose"}];
const client={
 auth:{getUser:async()=>({data:{user:authenticated?{id:"auth-fixture"}:null}})},
 rpc:async(name)=>{calls.push(name);return {data:rows,error:denied?Error("Denied"):null};},
 storage:{from:bucket=>({download:async name=>{calls.push([bucket,name]);return {data:"fixture bytes"};}})},
 from:table=>({select:columns=>({eq:(key,value)=>{calls.push([table,columns,key,value]);const q={order:()=>q,range:async(start,end)=>({data:Array.from({length:Math.max(0,Math.min(total-start,end-start+1))},(_,i)=>({meter_id:String(start+i)}))})};return q;}})})
};
const api=createAuthMapProfile(client);
assert.equal((await api.profile()).id,"fixture");
assert.equal((await api.profile()).password,undefined);
await api.download();await api.download(true);await api.read("meters");await api.read("custom_markers");
assert.deepEqual(calls.filter(Array.isArray),[["excels","a.xlsx"],["excels","geoCache_a.xlsx.json"],["meters","*","data_file","a.xlsx"],["custom_markers","*","data_file","a.xlsx"]]);
total=1201;const all=await api.read("meters");assert.equal(all.length,1201);assert.equal(new Set(all.map(r=>r.meter_id)).size,1201);total=0;
calls=[];await assert.rejects(api.read("users"),/Unsupported/);assert.equal(calls.length,0);
authenticated=false;await assert.rejects(api.download(),/Authentication/);assert.equal(calls.length,0);
authenticated=true;rows=[];await assert.rejects(api.read("meters"),/Linked/);
rows=[{id:"fixture",data_file:"NULL"}];await assert.rejects(api.download(),/Assigned/);
rows=[{id:"fixture",data_file:"a.xlsx"}];denied=true;await assert.rejects(api.download(),/Denied/);
assert.equal(calls.filter(Array.isArray).length,0);
console.log("PASS authenticated profile and assigned private map reads");
