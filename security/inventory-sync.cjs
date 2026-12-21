// Dependency-injected server worker candidate. Never import in browser.
// store must provide authoritative snapshots and a serialized per-file lease.
// db.invalidate must remove inventory before any parsing; publish must be atomic.
const {inventoryFromWorkbook}=require("./inventory-import.cjs");
const XLSX=require("xlsx");
const crypto=require("node:crypto");
const normalize=s=>String(s??"").trim().replace(/\s+/g," ").replace(/번지/g,"").replace(/ /g,"");
function coordinates(bytes,cacheBytes){
 const wb=XLSX.read(bytes,{type:"buffer"});
 const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{raw:true});
 let cache=cacheBytes?JSON.parse(cacheBytes.toString("utf8")):{};
 // Unwrap only actual wrappers, not a single address coordinate entry.
 while(Object.keys(cache).length===1){const v=Object.values(cache)[0];if(!v||typeof v!=="object"||"lat" in v||"lng" in v)break;cache=v;}
 const index=new Map();
 for(const [k,v] of Object.entries(cache)){
  const key=normalize(k);if(index.has(key))throw Error("Ambiguous cache address");
  index.set(key,v);
 }
 const result=new Map();
 for(const r of rows){
  const id=String(r["계기번호"]??"").replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g,"");
  if(!id)continue;
  const address=String(r["주소"]||"");
  let lat=parseFloat(r.lat??r["위도"]),lng=parseFloat(r.lng??r["경도"]);
  const v=index.get(normalize(address));
  if(v&&Number.isFinite(parseFloat(v.lat))&&Number.isFinite(parseFloat(v.lng))){lat=parseFloat(v.lat);lng=parseFloat(v.lng);}
  else if(!v&&index.size)throw Error("Unverified partial geoCache match");
  const no_coord=!Number.isFinite(lat)||!Number.isFinite(lng);
  if(!no_coord&&(Math.abs(lat)>90||Math.abs(lng)>180))throw Error("Invalid coordinates");
  const key=JSON.stringify([id,address]),entry={meter_id:id,address,no_coord,lat:no_coord?null:lat,lng:no_coord?null:lng};
  if(result.has(key)&&JSON.stringify(result.get(key))!==JSON.stringify(entry))throw Error("Conflicting coordinates");
  result.set(key,entry);
 }
 inventoryFromWorkbook(bytes);
 return [...result.values()];
}
const digest=b=>b?crypto.createHash("sha256").update(b).digest("hex"):null;
async function reconcile(file,store,db){
 if(typeof file!=="string"||!/^([^/\\]+)\.xlsx?$/i.test(file)||/^geoCache_/i.test(file))throw Error("Invalid file");
 return store.withFileLease(file,async()=>{
  await db.invalidate(file);
  const first=await store.snapshot(file);
  if(!first.workbook)return {deleted:true};
  const rows=coordinates(first.workbook,first.cache);
  const second=await store.snapshot(file);
  if(digest(first.workbook)!==digest(second.workbook)||digest(first.cache)!==digest(second.cache))throw Error("Snapshot changed");
  await db.publish(file,rows);
  return {count:rows.length};
 });
}
module.exports={coordinates,reconcile};
