const assert=require("node:assert/strict"),XLSX=require("xlsx");
const {advanceUploadPipeline}=require("./admin-upload-pipeline.cjs");
const op="80000000-0000-0000-0000-000000000001",prefix="incoming/secure/"+op,source=prefix+".xlsx",file="pipeline.xlsx",rootCache="geoCache_"+file+".json";
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([["계기번호","주소","모뎀MAC"],...Array.from({length:371},(_,i)=>[String(i+1).padStart(5,"0"),"가상 "+i,"001122334455"])]),"fixture");
const bytes=XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
(async()=>{
 let step="validate",validation,prep,queue=[],results=[],active,final,reg,prepared,lookups=0,loseAck=false;
 const objects=new Map([[source,bytes],["a.xlsx",Buffer.from("old workbook")],["geoCache_a.xlsx.json",Buffer.from("old cache")]]);
 const rpc=async(name,p)=>{
  assert.equal(p.p_operation,op);
  switch(name){
   case "amimaper_upload_next_step":return {step,...(["batch","finalize"].includes(step)?{claim_id:prep}:{})};
   case "amimaper_claim_upload_validation":assert.equal(step,"validate");step="needs_review";return {operation_id:op,claim_id:p.p_claim,storage_path:source,expected_bytes:bytes.length};
   case "amimaper_finish_upload_validation":assert.equal(p.p_status,"validated");validation=p;step="initialize";return true;
   case "amimaper_claim_upload_preparation":assert.equal(step,"initialize");step="needs_review";prep=p.p_claim;return {operation_id:op,claim_id:prep,source_path:source,source_bytes:validation.p_bytes,source_sha256:validation.p_digest,inventory_count:validation.p_count,workbook_path:prefix+"/prepared.xlsx",cache_path:prefix+"/geoCache.json"};
   case "amimaper_init_upload_batches":assert.equal(p.p_claim,prep);queue=p.p_addresses;step=queue.length?"batch":"finalize";return queue.length;
   case "amimaper_claim_upload_batch":assert.equal(step,"batch");assert.equal(p.p_claim,prep);step="needs_review";active=p.p_batch;return {done:false,batch_id:active,processed:results.length,total:queue.length,addresses:queue.slice(results.length,results.length+35)};
   case "amimaper_finish_upload_batch":assert.equal(p.p_batch,active);assert.equal(p.p_cursor,results.length);results.push(...p.p_results);step=results.length===queue.length?"finalize":"batch";return loseAck?null:results.length;
   case "amimaper_claim_upload_finalization":assert.equal(step,"finalize");assert.equal(p.p_claim,prep);final=p.p_final;step="needs_review";return {operation_id:op,final_id:final,source_path:source,source_bytes:validation.p_bytes,source_sha256:validation.p_digest,inventory_count:validation.p_count,total:queue.length,workbook_path:prefix+"/prepared.xlsx",cache_path:prefix+"/geoCache.json"};
   case "amimaper_read_upload_batch_results":assert.equal(p.p_final,final);return results.slice(p.p_after,p.p_after+100).map((v,i)=>({...v,ordinal:p.p_after+i+1}));
   case "amimaper_finish_upload_finalization":assert.equal(p.p_final,final);assert.equal(p.p_status,"prepared");prepared=p;step="register";return true;
   case "amimaper_claim_upload_registration":assert.equal(step,"register");reg=p.p_claim;step="needs_review";return {operation_id:op,claim_id:reg,file_name:file,workbook_path:prefix+"/prepared.xlsx",cache_path:prefix+"/geoCache.json",workbook_bytes:prepared.p_workbook_bytes,cache_bytes:prepared.p_cache_bytes,workbook_sha:prepared.p_workbook_sha,cache_sha:prepared.p_cache_sha,inventory_count:validation.p_count};
   case "amimaper_upload_registration_generation":assert.equal(p.p_claim,reg);return 2;
   case "amimaper_finish_upload_registration":assert.equal(p.p_claim,reg);assert.equal(p.p_generation,2);assert.equal(p.p_rows.length,371);assert.equal(p.p_rows.filter(r=>r.no_coord).length,185);step="registered";return file;
   default:throw Error("Unexpected RPC "+name);
  }
 };
 const openObject=async(bucket,path)=>{assert.equal(bucket,"excels");const data=objects.get(path);assert(data);return (async function*(){yield data;})();};
 const createObject=async(bucket,path,b,opts)=>{assert.equal(bucket,"excels");assert([prefix+"/prepared.xlsx",prefix+"/geoCache.json",file,rootCache].includes(path));assert.equal(opts.upsert,false);assert(!objects.has(path));objects.set(path,Buffer.from(b));return {path};};
 const lookup=async address=>{lookups++;return Number(address.split(" ")[1])%2?null:{lat:"36",lng:"127"};};
 const run=()=>advanceUploadPipeline({rpc,openObject,createObject,lookup},op);
 assert.equal((await run()).status,"validated");assert.deepEqual(await run(),{operationId:op,status:"initialized",total:371});
 for(let i=0;i<11;i++){const x=await run();assert.equal(x.processed,Math.min(371,(i+1)*35));assert.equal(x.status,i===10?"batches_complete":"processing");assert(!Object.hasOwn(x,"claimId"));}
 assert.equal(lookups,371);assert(!objects.has(file));
 assert.equal((await run()).status,"prepared");assert(!objects.has(file));
 assert.deepEqual(await run(),{operationId:op,status:"registered",fileName:file});assert.equal((await run()).status,"registered");assert.equal(lookups,371);
 assert.equal(objects.get("a.xlsx").toString(),"old workbook");assert.equal(objects.get("geoCache_a.xlsx.json").toString(),"old cache");assert(objects.get(source).equals(bytes));assert(objects.get(file).equals(objects.get(prefix+"/prepared.xlsx")));assert(objects.get(rootCache).equals(objects.get(prefix+"/geoCache.json")));
 const out=XLSX.read(objects.get(file),{type:"buffer"});assert(XLSX.utils.sheet_to_json(out.Sheets[out.SheetNames[0]]).every(r=>r["모뎀MAC"]==="001122334455"));
 step="batch";results=[];loseAck=true;await assert.rejects(run(),/BATCH_RESULT_UNCONFIRMED/);assert.equal(lookups,406);assert.equal(results.length,35); // no internal retry
 step="needs_review";assert.equal((await run()).status,"needs_review");assert.equal(lookups,406);
 console.log("PASS integrated staged-upload pipeline 371 addresses through registration, terminal state, no automatic retry and unchanged existing files");
})().catch(e=>{console.error(e);process.exitCode=1;});
