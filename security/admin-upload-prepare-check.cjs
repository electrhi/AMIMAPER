const assert=require("node:assert/strict");
const XLSX=require("xlsx"),{createHash}=require("node:crypto");
const {planWorkbook,prepareNextBatch,renderPreparedWorkbook,BATCH_SIZE}=require("./admin-upload-prepare.cjs");
const {validateWorkbook}=require("./workbook-preflight.cjs");
const {coordinates}=require("./inventory-sync.cjs");
const sha=b=>createHash("sha256").update(b).digest("hex");
const header=["계기번호","주소","위도","경도","도로명주소","건물명","모뎀MAC","계기타입","통신방식"];
const rows=[header,["00001","가상  주소",36,127,"가상로 1","기존 건물","001122334455","AMIGO","PLC"],["00002","가상 주소","","","","","AABBCCDDEEFF","G-Type","LTE"],["00003","미좌표 주소","","","","","0123456789AB","E-Type","PLC"],["00004","실패 주소","","","기존 도로명","기존 이름","123456789ABC","AMIGO","PLC"]];
function book(input){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(input),"fixture");return XLSX.write(wb,{type:"buffer",bookType:"xlsx",compression:true});}
function verified(bytes){return {status:"validated",bytes:bytes.length,sha256:sha(bytes),inventoryCount:validateWorkbook(bytes,bytes.length).inventoryCount};}
(async()=>{
 const bytes=book(rows),v=verified(bytes);
 assert.throws(()=>planWorkbook(bytes,{...v,sha256:"0".repeat(64)}),/UNVERIFIED_WORKBOOK/);
 assert.throws(()=>planWorkbook(bytes,{...v,inventoryCount:99}),/INVENTORY_CHANGED/);
 const plan=planWorkbook(bytes,v);
 assert.deepEqual(plan.pendingAddresses,["미좌표 주소","실패 주소"]);
 assert.equal(plan.geoCache["가상 주소"].building_source,"excel");
 assert.throws(()=>renderPreparedWorkbook(plan),/PROCESSING_INCOMPLETE/);
 const visited=[];
 const next=await prepareNextBatch(plan,async address=>{visited.push(address);if(address==="실패 주소")throw Error("fixture geocode error");return {lat:"36.1",lng:"127.1",road_address:"가상로 2",building_name:"보강 건물",building_source:"address"};});
 assert.deepEqual(visited,["미좌표 주소","실패 주소"]);
 assert.equal(plan.pendingAddresses.length,2);assert.equal(next.pendingAddresses.length,0);
 const out=renderPreparedWorkbook(next),wb=XLSX.read(out.workbook,{type:"buffer"});
 const result=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{defval:""});
 assert.equal(out.rowCount,4);assert.equal(out.inventoryCount,4);assert.equal(out.sourceSha256,v.sha256);assert.equal(out.workbookSha256,sha(out.workbook));assert.equal(out.cacheSha256,sha(out.cache));
 assert.deepEqual(result.map(r=>r["계기번호"]),["00001","00002","00003","00004"]);
 assert.deepEqual(result.map(r=>r["모뎀MAC"]),rows.slice(1).map(r=>r[6]));
 assert.deepEqual(result.map(r=>r["계기타입"]),rows.slice(1).map(r=>r[7]));
 assert.deepEqual(result.map(r=>r["통신방식"]),rows.slice(1).map(r=>r[8]));
 assert.deepEqual(result.map(r=>r["주소"]),rows.slice(1).map(r=>r[1]));
 assert.equal(result[0].lat,"36");assert.equal(result[1].lat,"36");assert.equal(result[1]["건물명"],"기존 건물");
 assert.equal(result[2].lat,"36.1");assert.equal(result[2]["도로명주소"],"가상로 2");
 assert.equal(result[3].lat,"");assert.equal(result[3]["도로명주소"],"기존 도로명");assert.equal(result[3]["건물명"],"기존 이름");
 const mapRows=coordinates(out.workbook,out.cache);
 assert.deepEqual(mapRows.map(r=>r.no_coord),[false,false,false,true]);
 assert.equal(mapRows[1].lat,36);assert.equal(mapRows[2].lng,127.1);
 // A batch respects the original 35-address and 4-worker limits.
 const many=book([header,...Array.from({length:40},(_,i)=>[String(i).padStart(5,"0"),"가상 "+i])]);
 const pending=planWorkbook(many,verified(many));let active=0,peak=0,count=0;
 const remaining=await prepareNextBatch(pending,async()=>{count++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return null;});
 assert.equal(count,BATCH_SIZE);assert(peak<=4);assert.equal(remaining.pendingAddresses.length,5);
 assert.throws(()=>renderPreparedWorkbook(remaining),/PROCESSING_INCOMPLETE/);
 console.log("PASS staged workbook preparation: source digest, existing fields, coordinate and no-coordinate parity, bounded batch, no publication");
})().catch(e=>{console.error(e);process.exitCode=1;});
