// Review-only trusted server worker. No HTTP route, publication or geocoding.
const {createHash,randomUUID}=require("node:crypto");
const {validateWorkbook,WorkbookValidationError,MAX_BYTES}=require("./workbook-preflight.cjs");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function validateStagedUpload({rpc,openObject},operationId){
 if(typeof operationId!=="string"||!uuid.test(operationId))throw Error("INVALID_OPERATION");
 const claimId=randomUUID();
 // Adapter must use a service-only RPC client and authenticated Storage stream.
 const j=await rpc("amimaper_claim_upload_validation",{p_operation:operationId,p_claim:claimId});
 const path="incoming/secure/"+operationId+".xlsx";
 if(!j||j.operation_id!==operationId||j.claim_id!==claimId||j.storage_path!==path||!Number.isSafeInteger(j.expected_bytes)||j.expected_bytes<1||j.expected_bytes>MAX_BYTES)throw Error("CLAIM_UNCONFIRMED");
 let result={p_status:"needs_review",p_bytes:null,p_digest:null,p_count:null};
 try {
  const stream=await openObject("excels",path);
  const parts=[];let size=0;
  for await(const chunk of stream){
   if(!(chunk instanceof Uint8Array))throw Error("Invalid stream");
   size+=chunk.byteLength;
   if(size>MAX_BYTES||size>j.expected_bytes)throw new WorkbookValidationError();
   parts.push(Buffer.from(chunk));
  }
  const bytes=Buffer.concat(parts,size),{inventoryCount}=validateWorkbook(bytes,j.expected_bytes);
  result={p_status:"validated",p_bytes:size,p_digest:createHash("sha256").update(bytes).digest("hex"),p_count:inventoryCount};
 }catch(e){if(e instanceof WorkbookValidationError)result.p_status="rejected";}
 // Never retry an ambiguous completion or silently move the object into root.
 const saved=await rpc("amimaper_finish_upload_validation",{p_operation:operationId,p_claim:claimId,...result});
 if(saved!==true)throw Error("VALIDATION_RESULT_UNCONFIRMED");
 return {operationId,status:result.p_status};
}
module.exports={validateStagedUpload};
