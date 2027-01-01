// Disposable Storage privacy transition. No production bucket changes.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
async function checkPrivacyTransition({api,service,anon,admin,worker,sql,expect,old,mime}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const bucket=service.storage.from("excels");
 const pair=["old.xlsx","geoCache_old.xlsx.json"];
 const contents=[old,Buffer.from("{}")];
 const publicRead=async name=>fetch(api+"/storage/v1/object/public/excels/"+encodeURIComponent(name)+"?fixture="+randomUUID(),{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
 const downloaded=async(client,name)=>Buffer.from(await expect(await client.storage.from("excels").download(name)).arrayBuffer());
 const assertPrivate=async()=>{
  assert.equal(expect(await service.storage.getBucket("excels")).public,false);
  for(let i=0;i<pair.length;i++){
   const name=pair[i],response=await publicRead(name);
   assert(!response.ok,"Public endpoint still exposes private fixture");
   await response.body?.cancel();
   assert((await anon.storage.from("excels").download(name)).error,"Anonymous SDK download succeeded");
   assert((await downloaded(worker,name)).equals(contents[i]));
   assert((await downloaded(admin,name)).equals(contents[i]));
   assert((await downloaded(service,name)).equals(contents[i]));
  }
 };
 // Emulate old permissive rules without dropping any new restrictive guard.
 sql("CREATE POLICY fixture_legacy_excel_access ON storage.objects FOR ALL TO anon,authenticated USING(bucket_id='excels') WITH CHECK(bucket_id='excels');");
 try{
  await assertPrivate();
  // Positive control: public bucket bypasses Storage SELECT RLS on public URLs.
  expect(await service.storage.updateBucket("excels",{public:true,fileSizeLimit:52428800}));
  assert.equal(expect(await service.storage.getBucket("excels")).public,true);
  for(let i=0;i<pair.length;i++){
   const response=await publicRead(pair[i]);assert(response.ok,"Public positive control failed");
   assert(Buffer.from(await response.arrayBuffer()).equals(contents[i]));
  }
  expect(await service.storage.updateBucket("excels",{public:false,fileSizeLimit:52428800}));
  await assertPrivate();
  // Permissive legacy policies must not re-enable anonymous or worker writes.
  for(const client of [anon,worker]){
   const denied=await client.storage.from("excels").upload("privacy-denied-fixture.xlsx",old,{upsert:false,contentType:mime});
   assert(denied.error,"Unprivileged upload allowed");
   const update=await client.storage.from("excels").update(pair[0],Buffer.from("denied-fixture"),{contentType:mime,upsert:false});
   assert(update.error,"Unprivileged update allowed");
   // Storage delete may return an empty successful result for invisible rows;
   // verify source bytes, not just HTTP status.
   await client.storage.from("excels").remove(pair);
  }
  assert.equal(sql("SELECT count(*) FROM storage.objects WHERE bucket_id='excels' AND name='privacy-denied-fixture.xlsx';"),"0");
  await assertPrivate();
  console.log("PASS real public URL exposure positive control, private transition, legacy policy restriction, authenticated workbook/cache and source byte preservation");
 }finally{
  expect(await service.storage.updateBucket("excels",{public:false,fileSizeLimit:52428800}));
  sql("DROP POLICY fixture_legacy_excel_access ON storage.objects;");
 }
}
module.exports={checkPrivacyTransition};
