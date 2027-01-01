// Actual local REST compatibility test for the existing administrative
// RPC contract, not the unavailable ExcelOpsStudio executable/source.
// All records and keys below are synthetic; no hosted credentials or data.
const assert=require("node:assert/strict");
const {createClient}=require("@supabase/supabase-js");
async function checkLegacyRpc({api,anon,service,admin,worker,sql,options}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 assert.equal(sql("SELECT has_function_privilege('service_role','public.upsert_meters_admin(jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.upsert_meters_admin(jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.upsert_meters_admin(jsonb)','EXECUTE');"),"t");
 const anonymous=createClient(api,anon,options);
 const id="LEGACY-RPC-01",unique="LEGACY-RPC-02",unscoped="LEGACY-RPC-03",rollback="LEGACY-RPC-04",address="가상 RPC 대조";
 const snapshot=()=>sql("SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY id),'[]'::jsonb) FROM public.meters m WHERE meter_id NOT LIKE 'LEGACY-RPC-%';");
 const original=snapshot();
 const records=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(jsonb_build_object('file',data_file,'id',meter_id,'status',status,'owner',owner_id) ORDER BY meter_id,data_file NULLS LAST),'[]'::jsonb) FROM public.meters WHERE meter_id LIKE 'LEGACY-RPC-%';"));
 const invoke=(client,rows)=>client.rpc("upsert_meters_admin",{rows});
 const ok=async rows=>{
  const result=await invoke(service,rows);
  assert.equal(result.error,null,"Trusted legacy RPC must succeed");
  assert.equal(result.data,null,"Preserve original void return contract");
 };
 const row=(meter_id,status,extra={})=>({meter_id,address,status,...extra});
 for(const client of [anonymous,worker,admin]){
  const denied=await invoke(client,[row(id,"완료",{data_file:"old.xlsx"})]);
  assert.equal(denied.error?.code,"42501","API role must be denied by function ACL");
 }
 assert.deepEqual(records(),[]);
 await ok([row(id,"완료",{data_file:"old.xlsx",owner_id:"original-old"}),row(unique,"완료",{data_file:"old.xlsx",owner_id:"original-unique"})]);
 await ok([row(id,"불가",{data_file:"integration.xlsx",owner_id:"original-new"})]);
 // Same meter/address in different datasets must not overwrite each other.
 assert.deepEqual(records(),[
  {file:"integration.xlsx",id,status:"불가",owner:"original-new"},
  {file:"old.xlsx",id,status:"완료",owner:"original-old"},
  {file:"old.xlsx",id:unique,status:"완료",owner:"original-unique"}
 ]);
 await ok([row(id,"완료",{data_file:"integration.xlsx",owner_id:"must-not-overwrite"})]);
 await ok([row(unique,"불가",{owner_id:"must-not-overwrite"})]);
 // Old client payloads without data_file still resolve a unique existing row.
 await ok([row(unscoped,"완료",{owner_id:"legacy-owner"})]);
 await ok([row(unscoped,"불가",{data_file:"",owner_id:"must-not-overwrite"})]);
 const before=records();
 assert.deepEqual(before,[
  {file:"integration.xlsx",id,status:"완료",owner:"original-new"},
  {file:"old.xlsx",id,status:"완료",owner:"original-old"},
  {file:"old.xlsx",id:unique,status:"불가",owner:"original-unique"},
  {file:null,id:unscoped,status:"불가",owner:"legacy-owner"}
 ]);
 const ambiguous=await invoke(service,[row(rollback,"완료",{data_file:"old.xlsx"}),row(id,"미방문")]);
 assert.equal(ambiguous.error?.code,"22023","Ambiguous unscoped request must fail explicitly");
 assert.deepEqual(records(),before,"Earlier writes in a rejected batch must roll back");
 assert.equal(snapshot(),original,"Pre-existing work records must be byte-for-byte logically unchanged");
 // Existing Auth reads still use dataset RLS even for rows written through
 // the trusted compatibility function; unscoped records are not worker-visible.
 const visible=await worker.from("meters").select("meter_id,data_file,status").like("meter_id","LEGACY-RPC-%");
 assert.equal(visible.error,null);
 assert.deepEqual(visible.data,[{meter_id:id,data_file:"integration.xlsx",status:"완료"}]);
 console.log("PASS real legacy administrative REST RPC: service-only ACL, scoped isolation, unscoped compatibility, owner preservation, atomic rejection and RLS reads");
}
module.exports={checkLegacyRpc};
