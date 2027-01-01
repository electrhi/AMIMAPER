const assert=require("node:assert/strict"),XLSX=require("xlsx");
const {performance}=require("node:perf_hooks");
const {coordinates}=require("./inventory-sync.cjs");
const n=10000,rows=[["계기번호","주소","위도","경도"]],cache={};
for(let i=0;i<n;i++){const address="가상동 "+(i+1)+"-5";rows.push([String(i+1).padStart(11,"0"),address,36,127]);cache[address]={lat:37,lng:128};}
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),"test");
const bytes=XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
const start=performance.now(),result=coordinates(bytes,Buffer.from(JSON.stringify(cache))),ms=performance.now()-start;
assert.equal(result.length,n);assert.ok(result.every((r,i)=>r.meter_id===rows[i+1][0]&&r.lat===37&&r.lng===128&&!r.no_coord));
console.log("PASS inventory performance",JSON.stringify({rows:n,ms:Math.round(ms),rssMiB:Math.round(process.memoryUsage().rss/1048576)}));
assert.ok(ms<30000,"Fixture processing exceeded 30 seconds");
