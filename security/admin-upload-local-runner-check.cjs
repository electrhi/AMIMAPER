const assert=require("node:assert/strict"),http=require("node:http");
const {createLocalAdapters,runOneLocalStep}=require("./admin-upload-local-runner.cjs");
const op="80000000-0000-0000-0000-000000000001",prefix="incoming/secure/"+op;
const key=[Buffer.from('{"alg":"HS256"}').toString("base64url"),Buffer.from('{"role":"service_role"}').toString("base64url"),Buffer.alloc(32,1).toString("base64url")].join(".");
(async()=>{
 let seen=[],mode="awaiting_upload",token,finishFails=false;
 const server=http.createServer(async(req,res)=>{
  try{
   assert.equal(req.headers.authorization,"Bearer "+key);assert.equal(req.headers.apikey,key);
   const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks);
   seen.push([req.method,req.url]);const json=(v)=>{res.setHeader("content-type","application/json");res.end(JSON.stringify(v));};
   if(req.url.startsWith("/rest/v1/rpc/")){
    const p=JSON.parse(body);assert.equal(p.p_operation,op);
    if(req.url.endsWith("amimaper_begin_upload_dispatch")){token=p.p_invocation;return json(true);}
    if(req.url.endsWith("amimaper_upload_next_step"))return json({step:mode});
    if(req.url.endsWith("amimaper_finish_upload_dispatch")){assert.equal(p.p_invocation,token);assert.equal(p.p_review,mode==="needs_review");return json(!finishFails);}
   }
   if(req.url==="/storage/v1/object/authenticated/excels/"+prefix+".xlsx"){assert.equal(req.method,"GET");return res.end("fixture");}
   if(req.url==="/storage/v1/object/excels/"+prefix+"/prepared.xlsx"){assert.equal(req.method,"POST");assert.equal(req.headers["x-upsert"],"false");assert.equal(body.toString(),"fixture");return json({Key:"excels/"+prefix+"/prepared.xlsx"});}
   if(req.url==="/storage/v1/object/authenticated/excels/redirect.xlsx"){res.statusCode=302;res.setHeader("location","http://127.0.0.1:"+server.address().port+"/must-not-follow");return res.end();}
   res.statusCode=400;res.end("fixture error");
  }catch{res.statusCode=500;res.end("fixture assertion failed");}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{
  const env={AMIMAPER_LOCAL_UPLOAD_ENABLED:"true",AMIMAPER_LOCAL_SUPABASE_URL:"http://127.0.0.1:"+server.address().port,AMIMAPER_LOCAL_SERVICE_ROLE_KEY:key};
  assert.throws(()=>createLocalAdapters({...env,AMIMAPER_LOCAL_UPLOAD_ENABLED:"false"},op),/DISABLED/);
  assert.throws(()=>createLocalAdapters({...env,AMIMAPER_LOCAL_SUPABASE_URL:"https://example.supabase.co"},op),/LOCAL_URL/);
  assert.throws(()=>createLocalAdapters({...env,AMIMAPER_LOCAL_SERVICE_ROLE_KEY:"not a key"},op),/SERVICE_ROLE/);
  const a=createLocalAdapters(env,op);
  await assert.rejects(a.rpc("amimaper_admin_assign_file",{p_operation:op}),/RPC_DENIED/);
  await assert.rejects(a.rpc("amimaper_upload_next_step",{p_operation:"other"}),/RPC_DENIED/);
  await assert.rejects(a.openObject("excels","../a.xlsx"),/OBJECT_PATH_DENIED/);
  await assert.rejects(a.createObject("excels",prefix+".xlsx",Buffer.from("fixture"),{upsert:false,contentType:"application/json"}),/OBJECT_PATH_DENIED/);
  await assert.rejects(a.createObject("excels",prefix+"/prepared.xlsx",Buffer.from("fixture"),{upsert:true,contentType:"application/json"}),/INVALID_OBJECT_WRITE/);
  assert.equal(seen.length,0);
  const stream=await a.openObject("excels",prefix+".xlsx"),parts=[];for await(const c of stream)parts.push(Buffer.from(c));assert.equal(Buffer.concat(parts).toString(),"fixture");
  assert.deepEqual(await a.createObject("excels",prefix+"/prepared.xlsx",Buffer.from("fixture"),{upsert:false,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),{path:prefix+"/prepared.xlsx"});
  await assert.rejects(a.openObject("excels","redirect.xlsx"));assert(!seen.some(x=>x[1]==="/must-not-follow"));
  seen=[];assert.deepEqual(await runOneLocalStep(a,op),{operationId:op,status:"awaiting_upload"});assert.equal(seen.length,3);
  seen=[];mode="batch";assert.deepEqual(await runOneLocalStep(a,op),{operationId:op,status:"blocked_geocoder"});assert.equal(seen.length,3);
  seen=[];mode="needs_review";assert.equal((await runOneLocalStep(a,op)).status,"needs_review");assert.equal(seen.length,3);
  seen=[];mode="unknown";await assert.rejects(runOneLocalStep(a,op),/PIPELINE_STATE_UNCONFIRMED/);assert.equal(seen.length,2);
  seen=[];mode="awaiting_upload";finishFails=true;await assert.rejects(runOneLocalStep(a,op),/DISPATCH_RESULT_UNCONFIRMED/);assert.equal(seen.length,3);
  console.log("PASS local HTTP transport: service-only scope, no overwrite/redirect, durable dispatch acknowledgment and missing-geocoder block");
 }finally{await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
