// Actual Supabase Auth/RLS/Storage/REST MFA boundary, disposable fixtures only.
const assert=require("node:assert/strict");
const {createClient}=require("@supabase/supabase-js");
async function checkAdminMfaRead({api,anonKey,admin,worker,service,sql,expect,options,old,stagePayload}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const session=expect(await admin.auth.getSession()).session;
 assert.equal(expect(await admin.auth.mfa.getAuthenticatorAssuranceLevel()).currentLevel,"aal1");
 // Preserve the password-only token and test it again after MFA upgrade.
 const stale=createClient(api,anonKey,{...options,global:{headers:{Authorization:"Bearer "+session.access_token}}});
 const files=["old.xlsx","geoCache_old.xlsx.json"];
 async function deny(c){
  assert.equal(expect(await c.rpc("amimaper_login_gate")),"mfa_required");
  assert.deepEqual(expect(await c.rpc("amimaper_auth_profile")),[]);
  for(const [table,columns] of [["users","id"],["meters","meter_id"],["custom_markers","id"],["excel_files","file_name"]]){
   assert.deepEqual(expect(await c.from(table).select(columns).limit(10)),[]);
  }
  for(const file of files)assert((await c.storage.from("excels").download(file)).error);
  const list=await c.storage.from("excels").list();
  assert(list.error||!list.data.some(o=>files.includes(o.name)));
  assert.equal((await c.rpc("amimaper_admin_locations")).error?.code,"42501");
  assert.equal((await c.rpc("amimaper_reserve_upload_stage",stagePayload)).error?.code,"42501");
 }
 await deny(admin);
 assert.equal(expect(await worker.rpc("amimaper_login_gate")),"ready");
 assert.equal(expect(await worker.rpc("amimaper_auth_profile"))[0].id,"fixture-worker");
 assert.equal(expect(await worker.from("meters").select("meter_id").eq("data_file","old.xlsx")).length,1);
 assert(Buffer.from(await expect(await worker.storage.from("excels").download("old.xlsx")).arrayBuffer()).equals(old));
 console.log("PASS real administrator aal1 profile, table, private Storage and privileged RPC denial; worker access unchanged");
 return async function afterMfa(){
  assert.equal(expect(await admin.rpc("amimaper_login_gate")),"ready");
  assert.equal(expect(await admin.rpc("amimaper_auth_profile"))[0].id,"fixture-admin");
  assert(expect(await admin.from("users").select("id")).some(x=>x.id==="fixture-worker"));
  assert.equal(expect(await admin.from("meters").select("meter_id").eq("data_file","old.xlsx")).length,1);
  assert(expect(await admin.from("excel_files").select("file_name")).some(x=>x.file_name==="old.xlsx"));
  assert(expect(await admin.rpc("amimaper_admin_locations")).some(x=>x.user_id==="fixture-worker"));
  for(const file of files)expect(await admin.storage.from("excels").download(file));
  await deny(stale);
  // A live password-only session for the same user remains denied after
  // a different session successfully completes MFA.
  console.log("PASS real administrator aal2 access and retained aal1 token denial");
 };
}
module.exports={checkAdminMfaRead};
