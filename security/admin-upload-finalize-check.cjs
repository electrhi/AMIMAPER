const assert=require("node:assert/strict"),XLSX=require("xlsx"),{createHash}=require("node:crypto");
const {finalizeDurableUpload}=require("./admin-upload-finalize.cjs");
const op="70000000-0000-0000-0000-000000000001",claim="71000000-0000-0000-0000-000000000001",prefix="incoming/secure/"+op,source=prefix+".xlsx",workbook=prefix+"/prepared.xlsx",cache=prefix+"/geoCache.json";
const rows=[["계기번호","주소","모뎀MAC"],...Array.from({length:371},(_,i)=>[String(i+1).padStart(5,"0"),"가상 "+i,"001122334455"])];
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),"fixture");
const bytes=XLSX.write(wb,{type:"buffer",bookType:"xlsx"}),digest=createHash("sha256").update(bytes).digest("hex");
(async()=>{
 let objects,wrong,missing,fail,finished,finalId,pages;
 const reset=()=>{objects=new Map([[source,bytes],["a.xlsx",Buffer.from("old")],["geoCache_a.xlsx.json",Buffer.from("old cache")]]);wrong=missing=fail=false;finished=null;pages=[];};
 const rpc=async(name,p)=>{
  assert.equal(p.p_operation,op);assert.equal(p.p_claim,claim);
  if(name==="amimaper_claim_upload_finalization"){finalId=p.p_final;return {operation_id:op,final_id:finalId,source_path:source,source_bytes:bytes.length,source_sha256:digest,inventory_count:371,total:371,workbook_path:workbook,cache_path:cache};}
  assert.equal(p.p_final,finalId);
  if(name==="amimaper_read_upload_batch_results"){pages.push(p.p_after);return Array.from({length:Math.min(100,371-p.p_after)-(missing?1:0)},(_,i)=>{const n=p.p_after+i;return {ordinal:n+1,address:wrong?"wrong":"가상 "+n,entry:n%2?null:{lat:"36",lng:"127",road_address:"가상로",building_name:"건물",building_source:"address"}};});}
  assert.equal(name,"amimaper_finish_upload_finalization");finished=p;return true;
 };
 const openObject=async(bucket,path)=>{assert.equal(bucket,"excels");const data=objects.get(path);if(!data)throw Error("missing");return (async function*(){yield data;})();};
 const createObject=async(bucket,path,b,opts)=>{assert.equal(bucket,"excels");assert([workbook,cache].includes(path));assert.equal(opts.upsert,false);if(path===cache&&fail)throw Error("failed");assert(!objects.has(path));objects.set(path,Buffer.from(b));return {path};};
 const run=()=>finalizeDurableUpload({rpc,openObject,createObject},op,claim);
 const unchanged=()=>{assert(objects.get(source).equals(bytes));assert.equal(objects.get("a.xlsx").toString(),"old");assert.equal(objects.get("geoCache_a.xlsx.json").toString(),"old cache");};
 reset();assert.equal((await run()).status,"prepared");assert.deepEqual(pages,[0,100,200,300]);assert.equal(finished.p_status,"prepared");
 const out=XLSX.read(objects.get(workbook),{type:"buffer"}),data=XLSX.utils.sheet_to_json(out.Sheets[out.SheetNames[0]],{defval:""});
 assert.equal(data.length,371);assert.equal(data[0].lat,"36");assert.equal(data[1].lat,"");assert.equal(data[370]["계기번호"],"00371");assert(data.every(r=>r["모뎀MAC"]==="001122334455"));unchanged();
 reset();wrong=true;assert.equal((await run()).status,"needs_review");assert.equal(objects.size,3);unchanged();
 reset();missing=true;assert.equal((await run()).status,"needs_review");assert.equal(objects.size,3);unchanged();
 reset();fail=true;assert.equal((await run()).status,"needs_review");assert(objects.has(workbook));assert(!objects.has(cache));unchanged();
 console.log("PASS durable final output 371 rows, paged result integrity, retained fields, partial failure and root preservation");
})().catch(e=>{console.error(e);process.exitCode=1;});
