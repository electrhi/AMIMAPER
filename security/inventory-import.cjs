// Server-only parser. No credentials, network, or production writes.
const XLSX=require("xlsx");
function inventoryFromWorkbook(bytes){
 const wb=XLSX.read(bytes,{type:"buffer"});
 const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{raw:true});
 const seen=new Map();
 for(const r of rows){
  const meter_id=String(r["계기번호"]??"").replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g,"").trim();
  if(!meter_id) continue;
  const address=String(r["주소"]||"");
  const lat=parseFloat(r.lat??r["위도"]??null),lng=parseFloat(r.lng??r["경도"]??null);
  const no_coord=!Number.isFinite(lat)||!Number.isFinite(lng);
  if(!no_coord && (Math.abs(lat)>90||Math.abs(lng)>180)) throw Error("Invalid coordinate");
  const key=JSON.stringify([meter_id,address]);
  if(seen.has(key)&&seen.get(key).no_coord!==no_coord) throw Error("Conflicting inventory");
  seen.set(key,{meter_id,address,no_coord});
 }
 if(!seen.size) throw Error("Empty inventory");
 return [...seen.values()];
}
module.exports={inventoryFromWorkbook};
if(require.main===module){
 const assert=require("node:assert/strict");
 const wb=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([["계기번호","주소","위도","경도"],["00 123","가상 주소",36,127],["00002","미좌표",null,127]]),"test");
 for(const bookType of ["xlsx","xls"]){
 const rows=inventoryFromWorkbook(XLSX.write(wb,{type:"buffer",bookType}));
 assert.deepEqual(rows,[{meter_id:"00123",address:"가상 주소",no_coord:false},{meter_id:"00002",address:"미좌표",no_coord:true}]);
 }
 console.log("PASS trusted inventory parser");
}
