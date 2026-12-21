const assert=require("node:assert/strict"),XLSX=require("xlsx");
const {coordinates,reconcile}=require("./inventory-sync.cjs");
function book(id){const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([["계기번호","주소","위도","경도"],[id,"가상동 1-2",36,127]]),"test");return XLSX.write(w,{type:"buffer",bookType:"xlsx"});}
(async()=>{
 let snap={workbook:book("001"),cache:Buffer.from(JSON.stringify({"가상동 1-2":{lat:37,lng:128}}))},rows=[],calls=[];
 const store={withFileLease:async(f,fn)=>fn(),snapshot:async()=>snap};
 const db={invalidate:async()=>{calls.push("invalidate");rows=[];},publish:async(f,r)=>{calls.push("publish");rows=r;}};
 await reconcile("a.xlsx",store,db);assert.equal(rows[0].lat,37);assert.equal(rows[0].meter_id,"001");
 snap={...snap,workbook:book("002")};await reconcile("a.xlsx",store,db);assert.equal(rows[0].meter_id,"002");
 snap={...snap,cache:Buffer.from(JSON.stringify({"가상동 1-21":{lat:37,lng:128}}))};await assert.rejects(reconcile("a.xlsx",store,db));assert.equal(rows.length,0);
 snap={workbook:null,cache:null};assert.deepEqual(await reconcile("a.xlsx",store,db),{deleted:true});assert.equal(rows.length,0);
 let n=0;store.snapshot=async()=>({workbook:book(++n===1?"001":"002"),cache:null});await assert.rejects(reconcile("a.xlsx",store,db),/Snapshot changed/);assert.equal(rows.length,0);
 assert.equal(coordinates(book("003"),null)[0].lat,36);
 assert.equal(calls.filter(x=>x==="publish").length,2);
 console.log("PASS inventory reconciliation candidate");
})().catch(e=>{console.error(e);process.exitCode=1;});
