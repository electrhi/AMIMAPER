// Dependency-injected server worker candidate. Never import in browser.
// store must provide authoritative snapshots and a serialized per-file lease.
// db.invalidate must remove inventory before any parsing; publish must be atomic.
const {inventoryFromWorkbook}=require("./inventory-import.cjs");
const XLSX=require("xlsx");
const crypto=require("node:crypto");
const {matchRows}=require("./map-coordinate-match.cjs");
function coordinates(bytes,cacheBytes){
 const wb=XLSX.read(bytes,{type:"buffer"});
 const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{raw:true});
 let cache=cacheBytes?JSON.parse(cacheBytes.toString("utf8")):{};
 // Unwrap only actual wrappers, not a single address coordinate entry.
 while(Object.keys(cache).length===1){const v=Object.values(cache)[0];if(!v||typeof v!=="object"||"lat" in v||"lng" in v)break;cache=v;}
 const result=new Map();
 const input=rows.filter(r=>String(r["계기번호"]??"").replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g,"")).map(r=>({meter_id:String(r["계기번호"]).replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g,""),address:String(r["주소"]||""),lat:parseFloat(r.lat??r["위도"]),lng:parseFloat(r.lng??r["경도"])}));
 for(const r of matchRows(cache,input)){
  const id=r.meter_id,address=r.address,lat=parseFloat(r.lat),lng=parseFloat(r.lng);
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
