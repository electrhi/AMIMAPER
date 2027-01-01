// Review-only worker. No network dispatch or root publication.
const {randomUUID}=require("node:crypto");
const {planWorkbook,renderPreparedWorkbook}=require("./admin-upload-prepare.cjs");
const {readExact}=require("./admin-upload-output.cjs");
const {MAX_BYTES}=require("./workbook-preflight.cjs");
const MAX_CACHE=16*1024*1024;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function finalizeDurableUpload({rpc,openObject,createObject},operationId,claimId){
 if(typeof operationId!=="string"||typeof claimId!=="string"||!uuid.test(operationId)||!uuid.test(claimId))throw Error("INVALID_OPERATION");
 const finalId=randomUUID(),base={p_operation:operationId,p_claim:claimId,p_final:finalId},prefix="incoming/secure/"+operationId,source=prefix+".xlsx",workbook=prefix+"/prepared.xlsx",cache=prefix+"/geoCache.json";
 const j=await rpc("amimaper_claim_upload_finalization",base);
 if(!j||j.operation_id!==operationId||j.final_id!==finalId||j.source_path!==source||j.workbook_path!==workbook||j.cache_path!==cache||!Number.isSafeInteger(j.total)||j.total<0||j.total>100000)throw Error("FINAL_CLAIM_UNCONFIRMED");
 let result={p_status:"needs_review",p_workbook_sha:null,p_cache_sha:null,p_workbook_bytes:null,p_cache_bytes:null};
 try{
  const bytes=await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  const plan=planWorkbook(bytes,{status:"validated",bytes:j.source_bytes,sha256:j.source_sha256,inventoryCount:j.inventory_count});
  if(plan.pendingAddresses.length!==j.total)throw Error("QUEUE_CHANGED");
  let cursor=0,cacheBytes=0;
  while(cursor<j.total){
   const page=await rpc("amimaper_read_upload_batch_results",{...base,p_after:cursor});
   if(!Array.isArray(page)||page.length!==Math.min(100,j.total-cursor))throw Error("RESULTS_INCOMPLETE");
   for(const row of page){
    if(!row||row.ordinal!==cursor+1||row.address!==plan.pendingAddresses[cursor]||!Object.hasOwn(row,"entry"))throw Error("RESULT_MISMATCH");
    if(row.entry!==null){
     const e=row.entry;
     if(!e||typeof e!=="object"||Array.isArray(e)||typeof e.lat!=="string"||typeof e.lng!=="string"||!Number.isFinite(Number.parseFloat(e.lat))||!Number.isFinite(Number.parseFloat(e.lng))||Math.abs(Number.parseFloat(e.lat))>90||Math.abs(Number.parseFloat(e.lng))>180)throw Error("INVALID_COORDINATE");
     cacheBytes+=Buffer.byteLength(JSON.stringify(e))+Buffer.byteLength(row.address);if(cacheBytes>MAX_CACHE)throw Error("CACHE_TOO_LARGE");
     plan.geoCache[row.address]=e;
    }
    cursor++;
   }
  }
  const out=renderPreparedWorkbook({...plan,pendingAddresses:[]});
  if(out.cache.length>MAX_CACHE)throw Error("CACHE_TOO_LARGE");
  await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  if((await createObject("excels",workbook,out.workbook,{upsert:false,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}))?.path!==workbook)throw Error("OUTPUT_UNCONFIRMED");
  if((await createObject("excels",cache,out.cache,{upsert:false,contentType:"application/json"}))?.path!==cache)throw Error("OUTPUT_UNCONFIRMED");
  await readExact(openObject,workbook,out.workbook.length,out.workbookSha256,MAX_BYTES);
  await readExact(openObject,cache,out.cache.length,out.cacheSha256,MAX_CACHE);
  await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  result={p_status:"prepared",p_workbook_sha:out.workbookSha256,p_cache_sha:out.cacheSha256,p_workbook_bytes:out.workbook.length,p_cache_bytes:out.cache.length};
 }catch{/* no automatic replay, deletion or root publication */}
 if(await rpc("amimaper_finish_upload_finalization",{...base,...result})!==true)throw Error("FINAL_RESULT_UNCONFIRMED");
 return {operationId,status:result.p_status};
}
module.exports={finalizeDurableUpload};
