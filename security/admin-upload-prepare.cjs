// REVIEW ONLY: in-memory processing candidate, no Storage writes or network.
// Pure row rules mirror the deployed process-excel-upload v7 helpers:
// safeStr, normalizeAddress, getCol, buildCacheFromRows, buildPendingAddresses,
// buildEnrichedRows. Network geocoding remains an injected adapter.
// Preserve the current first-sheet, defval:"", JSON-to-sheet behavior.
const XLSX=require("xlsx");
const {createHash}=require("node:crypto");
const {validateWorkbook,MAX_BYTES}=require("./workbook-preflight.cjs");
const {inventoryFromWorkbook}=require("./inventory-import.cjs");
const safeStr=value=>String(value??"").trim();
const normalizeAddress=value=>safeStr(value).replace(/\u3000/g," ").replace(/\s+/g," ");
const parseFiniteNumber=value=>{const n=Number.parseFloat(safeStr(value));return Number.isFinite(n)?n:null;};
const hasValidCoords=(lat,lng)=>parseFiniteNumber(lat)!==null&&parseFiniteNumber(lng)!==null;
const getCol=(row,names)=>{for(const name of names)if(row[name]!==undefined&&row[name]!==null&&safeStr(row[name])!=="")return row[name];return "";};
const sha=b=>createHash("sha256").update(b).digest("hex");
const BATCH_SIZE=35,MAX_CONCURRENCY=4;
function planWorkbook(bytes,validation){
 if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES||validation?.status!=="validated"||
 !Number.isSafeInteger(validation.bytes)||validation.bytes!==bytes.length||
 !/^[0-9a-f]{64}$/.test(validation.sha256||"")||sha(bytes)!==validation.sha256)
 throw Error("UNVERIFIED_WORKBOOK");
 const {inventoryCount}=validateWorkbook(bytes,validation.bytes);
 if(inventoryCount!==validation.inventoryCount)throw Error("INVENTORY_CHANGED");
 const wb=XLSX.read(bytes,{type:"buffer"}),sheetName=wb.SheetNames[0];
 const rows=XLSX.utils.sheet_to_json(wb.Sheets[sheetName],{defval:""});
 const geoCache=Object.create(null);
 for(const row of rows){
  const address=normalizeAddress(getCol(row,["주소","address"]));
  if(!address)continue;
  const lat=getCol(row,["lat","위도"]),lng=getCol(row,["lng","경도"]);
  if(!hasValidCoords(lat,lng))continue;
  geoCache[address]={
   lat:String(parseFiniteNumber(lat)),lng:String(parseFiniteNumber(lng)),
   road_address:safeStr(getCol(row,["도로명주소","road_address"])),
   building_name:safeStr(getCol(row,["건물명","building_name"])),building_source:"excel"
  };
 }
 const pendingAddresses=[...new Set(rows.map(row=>normalizeAddress(getCol(row,["주소","address"]))).filter(Boolean).filter(address=>!(geoCache[address]&&hasValidCoords(geoCache[address].lat,geoCache[address].lng))))];
 return {rows,sheetName,geoCache,pendingAddresses,sourceSha256:validation.sha256,inventoryCount};
}
// Exactly one bounded batch. No automatic retry; no root object publication.
// The injected lookup must implement the existing Kakao lookup/enrichment contract.
// A null result or one failed address leaves that address unresolved, as before.
async function prepareNextBatch(plan,lookup){
 if(!plan||!Array.isArray(plan.pendingAddresses)||typeof lookup!=="function")throw Error("INVALID_PLAN");
 const batch=plan.pendingAddresses.slice(0,BATCH_SIZE),geoCache=Object.assign(Object.create(null),plan.geoCache);
 let index=0,fatalLookup=null;
 await Promise.all(Array.from({length:Math.min(MAX_CONCURRENCY,batch.length)},async()=>{
  while(!fatalLookup&&index<batch.length){
   const address=batch[index++];
   try{
    const entry=await lookup(address);
    if(!entry||!hasValidCoords(entry.lat,entry.lng))continue;
    const lat=parseFiniteNumber(entry.lat),lng=parseFiniteNumber(entry.lng);
    if(Math.abs(lat)>90||Math.abs(lng)>180)continue;
    geoCache[address]={lat:safeStr(entry.lat),lng:safeStr(entry.lng),road_address:safeStr(entry.road_address),building_name:safeStr(entry.building_name),building_source:safeStr(entry.building_source),...(entry.place_meta&&typeof entry.place_meta==="object"?{place_meta:entry.place_meta}:{})};
   }catch(error){
    // Ordinary per-address failures stay unresolved. A provider/system failure
    // must not commit the entire batch as attempted/no-coordinate.
    if(error?.code==="GEOCODER_UNAVAILABLE")fatalLookup=error;
   }
  }
 }));
 if(fatalLookup)throw fatalLookup;
 return {...plan,geoCache,pendingAddresses:plan.pendingAddresses.slice(batch.length)};
}
function renderPreparedWorkbook(plan){
 if(!plan||plan.pendingAddresses.length!==0)throw Error("PROCESSING_INCOMPLETE");
 const rows=plan.rows.map(row=>{
  const entry=plan.geoCache[normalizeAddress(getCol(row,["주소","address"]))];
  return {...row,
   lat:hasValidCoords(entry?.lat,entry?.lng)?safeStr(entry.lat):safeStr(getCol(row,["lat","위도"])),
   lng:hasValidCoords(entry?.lat,entry?.lng)?safeStr(entry.lng):safeStr(getCol(row,["lng","경도"])),
   도로명주소:safeStr(entry?.road_address)||safeStr(getCol(row,["도로명주소","road_address"])),
   건물명:safeStr(entry?.building_name)||safeStr(getCol(row,["건물명","building_name"]))
  };
 });
 const out=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(out,XLSX.utils.json_to_sheet(rows),plan.sheetName||"Sheet1");
 const workbook=XLSX.write(out,{type:"buffer",bookType:"xlsx"});
 // Validate the generated workbook before returning it to a future publisher.
 // Do not replace the authoritative source, metadata, inventory or work status.
 const {inventoryCount}=validateWorkbook(workbook,workbook.length);
 if(inventoryCount!==plan.inventoryCount)throw Error("PREPARED_INVENTORY_CHANGED");
 const originalKeys=new Set(plan.rows.map(row=>JSON.stringify([String(row["계기번호"]??"").replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g,"").trim(),String(row["주소"]||"")])).filter(key=>JSON.parse(key)[0]));
 const preparedKeys=new Set(inventoryFromWorkbook(workbook).map(row=>JSON.stringify([row.meter_id,row.address])));
 if(originalKeys.size!==preparedKeys.size||[...originalKeys].some(key=>!preparedKeys.has(key)))throw Error("PREPARED_KEYS_CHANGED");
 const cache=Buffer.from(JSON.stringify(plan.geoCache,null,2),"utf8");
 return {workbook,cache,rowCount:rows.length,inventoryCount,sourceSha256:plan.sourceSha256,workbookSha256:sha(workbook),cacheSha256:sha(cache)};
}
module.exports={planWorkbook,prepareNextBatch,renderPreparedWorkbook,BATCH_SIZE,MAX_CONCURRENCY};
