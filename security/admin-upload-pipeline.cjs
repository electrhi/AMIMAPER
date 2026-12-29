// Review-only server orchestrator. One explicit call executes at most one step.
// Never expose the service RPC client, claim IDs, or scheduler to the browser.
const {validateStagedUpload}=require("./admin-upload-validation.cjs");
const {initDurablePreparation,processDurableBatch}=require("./admin-upload-batch.cjs");
const {finalizeDurableUpload}=require("./admin-upload-finalize.cjs");
const {registerPreparedUpload}=require("./admin-upload-register.cjs");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function checkId(v){if(typeof v!=="string"||!uuid.test(v))throw Error("INVALID_OPERATION");}
async function advanceUploadPipeline(adapters,operationId){
 checkId(operationId);
 // An exclusive trusted dispatcher must serialize invocations and stop on
 // unknown acknowledgments. SQL claims are the final concurrency guard.
 const state=await adapters.rpc("amimaper_upload_next_step",{p_operation:operationId});
 if(!state||typeof state.step!=="string")throw Error("PIPELINE_STATE_UNCONFIRMED");
 let result;
 switch(state.step){
  case "awaiting_upload":case "registered":case "rejected":case "needs_review":
   return {operationId,status:state.step};
  case "validate":
   result=await validateStagedUpload(adapters,operationId);
   return {operationId,status:result.status};
  case "initialize":
   result=await initDurablePreparation(adapters,operationId);
   return {operationId,status:"initialized",total:result.total};
  case "batch":
   // Do not claim addresses when no trusted geocoder is configured.
   if(typeof adapters.lookup!=="function")return {operationId,status:"blocked_geocoder"};
   checkId(state.claim_id);
   result=await processDurableBatch(adapters,operationId,state.claim_id);
   return {operationId,status:result.done?"batches_complete":"processing",processed:result.processed,total:result.total};
  case "finalize":
   checkId(state.claim_id);
   result=await finalizeDurableUpload(adapters,operationId,state.claim_id);
   return {operationId,status:result.status};
  case "register":
   result=await registerPreparedUpload(adapters,operationId);
   return {operationId,status:result.status,...(result.status==="registered"?{fileName:result.fileName}:{})};
  default:throw Error("PIPELINE_STATE_UNCONFIRMED");
 }
}
module.exports={advanceUploadPipeline};
