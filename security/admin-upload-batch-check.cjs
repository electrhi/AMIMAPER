const assert=require("node:assert/strict"),XLSX=require("xlsx"),{createHash}=require("node:crypto");
const {initDurablePreparation,processDurableBatch}=require("./admin-upload-batch.cjs");
const op="70000000-0000-0000-0000-000000000001",prefix="incoming/secure/"+op;
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([["계기번호","주소"],...Array.from({length:371},(_,i)=>[String(i+1).padStart(5,"0"),"가상 "+i])]),"fixture");
const bytes=XLSX.write(wb,{type:"buffer",bookType:"xlsx"}),digest=createHash("sha256").update(bytes).digest("hex");
(async()=>{
 let claim,addresses,cursor=0,active=null,results=[],wrongAck=false,peak=0,running=0,visited=[];
 const rpc=async(name,p)=>{
  if(name==="amimaper_claim_upload_preparation"){claim=p.p_claim;return {operation_id:op,claim_id:claim,source_path:prefix+".xlsx",source_bytes:bytes.length,source_sha256:digest,inventory_count:371,workbook_path:prefix+"/prepared.xlsx",cache_path:prefix+"/geoCache.json"};}
  assert.equal(p.p_claim,claim);assert.equal(p.p_operation,op);
  if(name==="amimaper_init_upload_batches"){addresses=p.p_addresses;return addresses.length;}
  if(name==="amimaper_claim_upload_batch"){if(active)throw Error("busy");if(cursor===addresses.length)return {done:true,processed:cursor,total:addresses.length};active=p.p_batch;return {done:false,batch_id:active,processed:cursor,total:addresses.length,addresses:addresses.slice(cursor,cursor+35)};}
  if(name==="amimaper_finish_upload_batch"){assert.equal(p.p_batch,active);assert.equal(p.p_cursor,cursor);assert.deepEqual(p.p_results.map(x=>x.address),addresses.slice(cursor,cursor+35));results.push(...p.p_results);cursor+=p.p_results.length;active=null;return wrongAck?null:cursor;}
  throw Error("unexpected RPC");
 };
 const openObject=async(bucket,path)=>{assert.equal(bucket,"excels");assert.equal(path,prefix+".xlsx");return (async function*(){yield bytes;})();};
 const lookup=async(address)=>{visited.push(address);running++;peak=Math.max(peak,running);await new Promise(resolve=>setImmediate(resolve));running--;return address.endsWith("0")?null:{lat:"36",lng:"127",building_source:"address"};};
 const started=await initDurablePreparation({rpc,openObject},op);assert.equal(started.total,371);
 for(let i=0;i<11;i++){
  // Each independent call has no local cursor; DB is the authority.
  const result=await processDurableBatch({rpc,lookup},op,started.claimId);
  assert.equal(result.processed,Math.min((i+1)*35,371));assert.equal(result.done,i===10);
 }
 assert.equal(visited.length,371);assert.equal(new Set(visited).size,371);assert(peak<=4);assert.equal(results.filter(r=>r.entry===null).length,38);
 assert.deepEqual(await processDurableBatch({rpc,lookup},op,started.claimId),{processed:371,total:371,done:true});assert.equal(visited.length,371);
 cursor=0;results=[];visited=[];wrongAck=true;await assert.rejects(processDurableBatch({rpc,lookup},op,started.claimId),/BATCH_RESULT_UNCONFIRMED/);assert.equal(cursor,35);assert.equal(visited.length,35);
 console.log("PASS durable worker 371 addresses, independent checkpoints, no duplicate lookup after completion and uncertain acknowledgment");
})().catch(e=>{console.error(e);process.exitCode=1;});
