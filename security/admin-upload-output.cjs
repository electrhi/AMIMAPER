// Review-only service worker, never imported by the browser.
// Adapters must use trusted service RPCs and bounded authenticated Storage streams.
// This does NOT publish a file to the root, change assignments or update excel_files.
const {createHash,randomUUID}=require("node:crypto");
const {planWorkbook,prepareNextBatch,renderPreparedWorkbook}=require("./admin-upload-prepare.cjs");
const {MAX_BYTES}=require("./workbook-preflight.cjs");
const MAX_CACHE_BYTES=16*1024*1024;
const sha=b=>createHash("sha256").update(b).digest("hex");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function readExact(openObject,path,size,digest,limit){
 if(!Number.isSafeInteger(size)||size<1||size>limit||!(/^[0-9a-f]{64}$/.test(digest||"")))throw Error("INVALID_OBJECT_METADATA");
 const chunks=[];let n=0;
 for await(const chunk of await openObject("excels",path)){
  if(!(chunk instanceof Uint8Array))throw Error("INVALID_OBJECT_STREAM");
  n+=chunk.byteLength;if(n>size)throw Error("OBJECT_SIZE_CHANGED");chunks.push(Buffer.from(chunk));
 }
 const b=Buffer.concat(chunks,n);
 if(n!==size||sha(b)!==digest)throw Error("OBJECT_CHANGED");
 return b;
}
async function prepareStagedUpload({rpc,openObject,createObject,lookup},operationId){
 if(typeof operationId!=="string"||!uuid.test(operationId))throw Error("INVALID_OPERATION");
 const claimId=randomUUID(),prefix="incoming/secure/"+operationId,source=prefix+".xlsx",workbookPath=prefix+"/prepared.xlsx",cachePath=prefix+"/geoCache.json";
 const j=await rpc("amimaper_claim_upload_preparation",{p_operation:operationId,p_claim:claimId});
 if(!j||j.operation_id!==operationId||j.claim_id!==claimId||j.source_path!==source||j.workbook_path!==workbookPath||j.cache_path!==cachePath)throw Error("CLAIM_UNCONFIRMED");
 let result={p_status:"needs_review",p_workbook_sha:null,p_cache_sha:null,p_workbook_bytes:null,p_cache_bytes:null};
 try {
  const bytes=await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  let plan=planWorkbook(bytes,{status:"validated",bytes:j.source_bytes,sha256:j.source_sha256,inventoryCount:j.inventory_count});
  // This single-worker prototype intentionally has a bounded address budget.
  // Larger jobs require the reviewed durable chunk/lease implementation.
  if(plan.pendingAddresses.length>350)throw Error("DURABLE_PROCESSOR_REQUIRED");
  while(plan.pendingAddresses.length)plan=await prepareNextBatch(plan,lookup);
  const out=renderPreparedWorkbook(plan);
  if(out.cache.length>MAX_CACHE_BYTES)throw Error("CACHE_TOO_LARGE");
  await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  const a=await createObject("excels",workbookPath,out.workbook,{upsert:false,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
  if(a?.path!==workbookPath)throw Error("WORKBOOK_WRITE_UNCONFIRMED");
  const b=await createObject("excels",cachePath,out.cache,{upsert:false,contentType:"application/json"});
  if(b?.path!==cachePath)throw Error("CACHE_WRITE_UNCONFIRMED");
  await readExact(openObject,workbookPath,out.workbook.length,out.workbookSha256,MAX_BYTES);
  await readExact(openObject,cachePath,out.cache.length,out.cacheSha256,MAX_CACHE_BYTES);
  await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
  result={p_status:"prepared",p_workbook_sha:out.workbookSha256,p_cache_sha:out.cacheSha256,p_workbook_bytes:out.workbook.length,p_cache_bytes:out.cache.length};
 }catch{/* leave partial objects private, never delete or retry automatically */}
 const saved=await rpc("amimaper_finish_upload_preparation",{p_operation:operationId,p_claim:claimId,...result});
 if(saved!==true)throw Error("PREPARATION_RESULT_UNCONFIRMED");
 return {operationId,status:result.p_status};
}
module.exports={prepareStagedUpload,readExact};
