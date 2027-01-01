// Real Storage object backup/restore in a disposable stack only.
// Selected synthetic fixture files, no production storage or credentials.
const assert=require("node:assert/strict");
const {createHash,randomBytes}=require("node:crypto");
const {mkdtemp,writeFile,readFile,rm,stat}=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
async function checkStorageBackup({api,service,admin,worker,expect}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const names=["old.xlsx","geoCache_old.xlsx.json","integration.xlsx","geoCache_integration.xlsx.json","webhook-fixture.xlsx"];
 const dir=await mkdtemp(join(tmpdir(),"amimaper-storage-fixture-"));
 const target="amimaper-restore-"+randomBytes(8).toString("hex");
 const source=service.storage.from("excels"),destination=service.storage.from(target);
 let created=false;
 async function read(bucket,name){
  const blob=expect(await bucket.download(name));
  assert(blob.size>0&&blob.size<=50*1024*1024,"Invalid fixture object size");
  return Buffer.from(await blob.arrayBuffer());
 }
 try{
  assert.equal((await stat(dir)).mode&0o077,0);
  const manifest=[];
  for(const name of names){
   const bytes=await read(source,name);
   await writeFile(join(dir,name),bytes,{mode:0o600,flag:"wx"});
   manifest.push({name,size:bytes.length,sha256:hash(bytes)});
  }
  await writeFile(join(dir,"manifest.json"),JSON.stringify(manifest),{mode:0o600,flag:"wx"});
  const saved=JSON.parse(await readFile(join(dir,"manifest.json"),"utf8"));
  assert.deepEqual(saved,manifest);
  expect(await service.storage.createBucket(target,{public:false}));
  created=true;
  const info=expect(await service.storage.getBucket(target));
  assert.equal(info.public,false);
  for(const entry of saved){
   const bytes=await readFile(join(dir,entry.name));
   assert.equal(bytes.length,entry.size);
   assert.equal(hash(bytes),entry.sha256);
   expect(await destination.upload(entry.name,bytes,{upsert:false,contentType:entry.name.endsWith(".json")?"application/json":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
   const restored=await read(destination,entry.name);
   assert(restored.equals(bytes),"Restored fixture object differs");
   for(const client of [admin,worker]){
    assert((await client.storage.from(target).download(entry.name)).error,"Browser role read restored private object");
   }
  }
  for(const entry of saved){
   assert.equal(hash(await read(source,entry.name)),entry.sha256,"Source object changed during backup/restore");
  }
  console.log("PASS actual Storage API backup to private files, SHA-256 manifest, separate private bucket restoration and browser denial");
 }finally{
  try{
   if(created){
    expect(await destination.remove(names));
    expect(await service.storage.deleteBucket(target));
   }
  }finally{await rm(dir,{recursive:true,force:true});}
 }
}
module.exports={checkStorageBackup};
