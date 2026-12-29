// Review-only service adapter. One invocation processes one durable batch.
const {randomUUID}=require("node:crypto");
const {planWorkbook,prepareNextBatch}=require("./admin-upload-prepare.cjs");
const {readExact}=require("./admin-upload-output.cjs");
const {MAX_BYTES}=require("./workbook-preflight.cjs");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function checkId(id){if(typeof id!=="string"||!uuid.test(id))throw Error("INVALID_OPERATION");}
async function initDurablePreparation({rpc,openObject},operationId){
 checkId(operationId);
 const claimId=randomUUID(),prefix="incoming/secure/"+operationId,source=prefix+".xlsx";
 const j=await rpc("amimaper_claim_upload_preparation",{p_operation:operationId,p_claim:claimId});
 if(!j||j.operation_id!==operationId||j.claim_id!==claimId||j.source_path!==source||j.workbook_path!==prefix+"/prepared.xlsx"||j.cache_path!==prefix+"/geoCache.json")throw Error("CLAIM_UNCONFIRMED");
 const bytes=await readExact(openObject,source,j.source_bytes,j.source_sha256,MAX_BYTES);
 const plan=planWorkbook(bytes,{status:"validated",bytes:j.source_bytes,sha256:j.source_sha256,inventoryCount:j.inventory_count});
 const total=await rpc("amimaper_init_upload_batches",{p_operation:operationId,p_claim:claimId,p_addresses:plan.pendingAddresses});
 if(total!==plan.pendingAddresses.length)throw Error("QUEUE_UNCONFIRMED");
 // Only the trusted scheduler receives claimId; never return it to a browser.
 return {operationId,claimId,total};
}
async function processDurableBatch({rpc,lookup},operationId,claimId){
 checkId(operationId);checkId(claimId);
 const batchId=randomUUID(),base={p_operation:operationId,p_claim:claimId};
 const j=await rpc("amimaper_claim_upload_batch",{...base,p_batch:batchId});
 if(!j||!Number.isSafeInteger(j.processed)||!Number.isSafeInteger(j.total)||j.processed<0||j.total>100000||j.processed>j.total)throw Error("BATCH_UNCONFIRMED");
 if(j.done===true&&j.processed===j.total)return {processed:j.processed,total:j.total,done:true};
 if(j.done!==false||j.batch_id!==batchId||!Array.isArray(j.addresses)||j.addresses.length!==Math.min(35,j.total-j.processed)||j.addresses.length<1||new Set(j.addresses).size!==j.addresses.length||j.addresses.some(a=>typeof a!=="string"||!a.trim()||Buffer.byteLength(a)>2048))throw Error("BATCH_UNCONFIRMED");
 const plan=await prepareNextBatch({pendingAddresses:j.addresses,geoCache:Object.create(null)},lookup);
 const results=j.addresses.map(address=>({address,entry:plan.geoCache[address]??null}));
 const saved=await rpc("amimaper_finish_upload_batch",{...base,p_batch:batchId,p_cursor:j.processed,p_results:results});
 if(saved!==j.processed+results.length)throw Error("BATCH_RESULT_UNCONFIRMED");
 return {processed:saved,total:j.total,done:saved===j.total};
}
module.exports={initDurablePreparation,processDurableBatch};
