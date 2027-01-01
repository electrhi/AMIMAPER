const {coordinates}=require("./inventory-sync.cjs");
const {createHash,timingSafeEqual}=require("node:crypto");
const hash=b=>createHash("sha256").update(b).digest();
function eventFiles(event){
 if(event.schema!=="storage"||event.table!=="objects"||!["INSERT","UPDATE","DELETE"].includes(event.type))throw Error("Invalid event");
 const files=new Set();
 for(const row of [event.old_record,event.record]){
  if(row?.bucket_id!=="excels"||typeof row.name!=="string")continue;
  const name=row.name.replace(/^geoCache_(.+\.xlsx?)\.json$/i,"$1");
  if(/^[^/\\]+\.xlsx?$/i.test(name)&&!/^geoCache_/i.test(name))files.add(name);
 }
 return [...files];
}
// Server-only handler. snapshot must read current Storage objects, never event bytes.
// The dispatcher supplies a generation resolver. The reusable HTTP adapter
// uses a read-only revision fence; only historical isolated fixtures begin a generation.
function createHandler({secret,snapshot,rpc,generationFor}){
 if(typeof generationFor!=="function")throw Error("Generation resolver required");
 if(typeof secret!=="string"||secret.length<32)throw Error("Webhook secret required");
 return async function handle(token,event){
  if(!timingSafeEqual(hash(String(token??"")),hash(secret)))throw Error("Unauthorized");
  for(const file of eventFiles(event)){
   const generation=await generationFor(file,event);
   if(generation===null)continue; // superseded or already terminal; never invalidate
   const a=await snapshot(file);
   if(!a.workbook)continue;
   const rows=coordinates(a.workbook,a.cache);
   const b=await snapshot(file);
   const fingerprint=s=>JSON.stringify([s.workbook?hash(s.workbook).toString("hex"):null,s.cache?hash(s.cache).toString("hex"):null]);
   if(fingerprint(a)!==fingerprint(b))throw Error("Snapshot changed");
   await rpc("amimaper_publish_generation",{p_file:file,p_generation:generation,p_rows:rows});
  }
 };
}
module.exports={eventFiles,createHandler};
