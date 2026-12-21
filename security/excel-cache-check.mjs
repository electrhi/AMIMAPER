import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { loadExcelRows, invalidateExcelCache } from "../src/excel-cache.js";
const ws=XLSX.utils.aoa_to_sheet([["계기번호","모뎀MAC","주소","위도","빈 셀"],["00001234567","00AABBCCDDEE","대전광역시",36.35,null],[123,"000000000000","한글 주소",0,null]]);
ws.A3.z="00000000000";
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,"가상");
for(const bookType of ["xlsx","xls"]){
 invalidateExcelCache();
 const bytes=XLSX.write(wb,{type:"buffer",bookType});
 let downloads=0;
 const download=async()=>{downloads++;return new Blob([bytes]);};
 const file="synthetic."+bookType;
 const main=await loadExcelRows(file,download,{raw:true});
 const phone=await loadExcelRows(file,download,{raw:false,defval:""});
 assert.equal(main[0]["계기번호"],"00001234567");
 assert.equal(main[0]["모뎀MAC"],"00AABBCCDDEE");
 assert.equal(main[0]["주소"],"대전광역시");
 assert.equal(main[1]["위도"],0);
 assert.equal(main[0]["빈 셀"],undefined);
 assert.equal(phone[0]["빈 셀"],"");
 assert.equal(phone[0]["계기번호"],"00001234567");
 assert.equal(phone[1]["계기번호"],"00000000123");
 assert.equal(main[1]["계기번호"],123); // Existing raw numeric behavior; not a padding guarantee.
 assert.equal(downloads,1);
 assert.strictEqual(await loadExcelRows(file,download,{raw:true}),main);
 await loadExcelRows(file,download,{raw:false,defval:"",force:true});
 assert.equal(downloads,2);
 invalidateExcelCache(file);
 await assert.rejects(loadExcelRows(file,async()=>{throw Error("synthetic failure");}));
 await loadExcelRows(file,download);
 assert.equal(downloads,3);
 console.log("PASS actual Excel cache "+bookType);
}
