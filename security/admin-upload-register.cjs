// Review-only server adapter. No live Storage client or dispatcher.
const {randomUUID}=require("node:crypto");
const {readExact}=require("./admin-upload-output.cjs");
const {coordinates}=require("./inventory-sync.cjs");
const {MAX_BYTES}=require("./workbook-preflight.cjs");
const MAX_CACHE=16*1024*1024;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function registerPreparedUpload({rpc,openObject,createObject},operationId){
 if(typeof operationId!=="string"||!uuid.test(operationId))throw Error("INVALID_OPERATION");
 const claim=randomUUID(),base={p_operation:operationId,p_claim:claim},prefix="incoming/secure/"+operationId;
 const j=await rpc("amimaper_claim_upload_registration",base);
 if(!j||j.operation_id!==operationId||j.claim_id!==claim||j.workbook_path!==prefix+"/prepared.xlsx"||j.cache_path!==prefix+"/geoCache.json"||typeof j.file_name!=="string"||!(/^[\w.\-가-힣]+\.xlsx$/i.test(j.file_name))||/^geocache_/i.test(j.file_name)||Buffer.byteLength(j.file_name)>240)throw Error("REGISTRATION_CLAIM_UNCONFIRMED");
 const file=j.file_name,cacheName="geoCache_"+file+".json";
 try{
  const book=await readExact(openObject,j.workbook_path,j.workbook_bytes,j.workbook_sha,MAX_BYTES);
  const cache=await readExact(openObject,j.cache_path,j.cache_bytes,j.cache_sha,MAX_CACHE);
  const rows=coordinates(book,cache);
  if(rows.length!==j.inventory_count)throw Error("INVENTORY_CHANGED");
  if((await createObject("excels",file,book,{upsert:false,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}))?.path!==file)throw Error("ROOT_WRITE_UNCONFIRMED");
  if((await createObject("excels",cacheName,cache,{upsert:false,contentType:"application/json"}))?.path!==cacheName)throw Error("ROOT_WRITE_UNCONFIRMED");
  const generation=await rpc("amimaper_upload_registration_generation",base);
  if(!Number.isSafeInteger(generation)||generation<1)throw Error("GENERATION_UNCONFIRMED");
  await readExact(openObject,file,j.workbook_bytes,j.workbook_sha,MAX_BYTES);
  await readExact(openObject,cacheName,j.cache_bytes,j.cache_sha,MAX_CACHE);
  const name=await rpc("amimaper_finish_upload_registration",{...base,p_generation:generation,p_rows:rows});
  if(name!==file)throw Error("REGISTRATION_UNCONFIRMED");
  return {operationId,status:"registered",fileName:file};
 }catch{
  // A lost completion response may already have committed. Never claim failure
  // or retry if the server cannot confirm the review-state transition.
  if(await rpc("amimaper_fail_upload_registration",base)!==true)throw Error("REGISTRATION_RESULT_UNCONFIRMED");
  return {operationId,status:"needs_review"};
 }
}
module.exports={registerPreparedUpload};
