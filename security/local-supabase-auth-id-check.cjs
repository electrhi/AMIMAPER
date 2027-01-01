// Real local GoTrue + Data API. Synthetic identity only.
const assert=require("node:assert/strict");
const {randomBytes}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
async function checkAuthId({api,anonKey,service,sql,expect,options}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const id="Fixture-전환",renamed="Fixture-전환-renamed",oldPassword="legacy-fixture-not-reused",newPassword=randomBytes(24).toString("hex");
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const alias=await legacyIdPreviewEmail(id);
 assert.equal(await legacyIdPreviewEmail(" "+id+" "),alias);
 assert.notEqual(await legacyIdPreviewEmail(id.toLowerCase()),alias);
 assert.match(alias,/^[0-9a-f]{64}@amimaper[.]example[.]com$/);
 await assert.rejects(legacyIdPreviewEmail(""));
 const client=createClient(api,anonKey,options);
 const before=sql("SELECT count(*) FROM amimaper_private.auth_links;");
 let authId;
 try{
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(id)+",'old.xlsx','모뎀작업자',false,'OFF',"+q(oldPassword)+");");
  const created=expect(await service.auth.admin.createUser({email:alias,password:newPassword,email_confirm:true}));
  authId=created.user.id;
  assert((await signInWithLegacyIdPreview(client,id,oldPassword)).error,"Legacy password must not be reused");
  expect(await signInWithLegacyIdPreview(client,id,newPassword));
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert((await client.storage.from("excels").download("old.xlsx")).error,"Unlinked account must not access workbook");
  // Trusted fixture-only link; never link using a matching email or client input.
  sql("INSERT INTO amimaper_private.auth_links(auth_user_id,legacy_user_id) VALUES("+q(authId)+","+q(id)+");");
  const profile=expect(await client.rpc("amimaper_auth_profile"));
  assert.equal(profile.length,1);assert.equal(profile[0].id,id);assert.equal(profile[0].data_file,"old.xlsx");
  expect(await client.storage.from("excels").download("old.xlsx"));
  expect(await client.storage.from("excels").download("geoCache_old.xlsx.json"));
  assert((await client.from("users").select("password").eq("id",id)).error,"Legacy password must remain inaccessible");
  // The existing lifecycle trigger removes links on rename. Recreating the old
  // username must not restore access to the prior Auth account.
  sql("UPDATE public.users SET id="+q(renamed)+" WHERE id="+q(id)+";");
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert((await client.storage.from("excels").download("old.xlsx")).error);
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(id)+",'old.xlsx','모뎀작업자',false,'OFF','new-fixture-row');");
  assert.deepEqual(expect(await client.rpc("amimaper_auth_profile")),[]);
  assert((await client.storage.from("excels").download("old.xlsx")).error);
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),before);
  console.log("PASS real username-compatible Auth login with new password, explicit link, private pair and rename/reuse denial");
 }finally{
  await client.auth.signOut({scope:"local"});
  sql("DELETE FROM public.users WHERE id IN ("+q(id)+","+q(renamed)+");");
  if(authId)expect(await service.auth.admin.deleteUser(authId));
 }
}
module.exports={checkAuthId};
