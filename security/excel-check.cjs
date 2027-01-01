const assert = require("node:assert/strict");
const XLSX = require("xlsx");
const rows = [
 ["계기번호","모뎀MAC","주소","도로명주소","빈 셀","순번"],
 ["00001234567","00AABBCCDDEE","대전시 중구 용두동 56-98","대전 중구 용두로38번길 33",null,759],
 ["98190297596","44B43331A5E2","대전광역시 유성구","한글 주소", "",760],
 ["00000000000","000000000000","주소\n상세",null,null,0]
];
for (const bookType of ["xlsx","xls"]) {
 const wb=XLSX.utils.book_new();
 const ws=XLSX.utils.aoa_to_sheet(rows);
 XLSX.utils.book_append_sheet(wb,ws,"가상검침");
 const bytes=XLSX.write(wb,{type:"buffer",bookType});
 const read=XLSX.read(bytes,{type:"buffer"});
 const sheet=read.Sheets["가상검침"];
 const actual=XLSX.utils.sheet_to_json(sheet,{header:1,defval:null,raw:true});
 for(let r=0;r<rows.length;r++) for(let c=0;c<rows[r].length;c++){
  const expected=rows[r][c];
  if(expected===null || expected==="") assert([null,"",undefined].includes(actual[r][c]),bookType+" blank "+r+","+c);
  else assert.equal(actual[r][c],expected,bookType+" cell "+r+","+c);
 }
 assert.equal(sheet.A2.t,"s");
 assert.equal(sheet.B2.t,"s");
 assert.equal(sheet.A4.v,"00000000000");
 assert.equal(sheet.F4.v,0);
 const objects=XLSX.utils.sheet_to_json(sheet,{defval:"",raw:true});
 assert.equal(objects[0]["계기번호"],"00001234567");
 assert.equal(objects[0]["모뎀MAC"],"00AABBCCDDEE");
 assert.equal(objects[0]["빈 셀"],"");
 const formatted=XLSX.utils.aoa_to_sheet([[123]]);
 formatted.A1.z="00000000000";
 assert.equal(XLSX.utils.sheet_to_json(formatted,{header:1,raw:false})[0][0],"00000000123");
 console.log("PASS Excel round trip "+bookType+" SheetJS "+XLSX.version);
}
