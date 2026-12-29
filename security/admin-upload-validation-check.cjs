const assert=require("node:assert/strict");
const XLSX=require("xlsx");
const {validateWorkbook,WorkbookValidationError}=require("./workbook-preflight.cjs");
const {validateStagedUpload}=require("./admin-upload-validation.cjs");
const op="30000000-0000-0000-0000-000000000001",path="incoming/secure/"+op+".xlsx";
function book(rows,opts={}){
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),"fixture");
 return XLSX.write(wb,{type:"buffer",bookType:"xlsx",...opts});
}
const rows=[["계기번호","주소","위도","경도"],["00001","가상 주소",36,127],["00002","미좌표",null,127]];
const bytes=book(rows,{compression:true});
for(const b of [bytes,book(rows)])assert.deepEqual(validateWorkbook(b,b.length),{inventoryCount:2});
assert.throws(()=>validateWorkbook(bytes,bytes.length+1),WorkbookValidationError);
assert.throws(()=>validateWorkbook(Buffer.from("not a workbook"),14),WorkbookValidationError);
const empty=book([["계기번호","주소"]]);assert.throws(()=>validateWorkbook(empty,empty.length),WorkbookValidationError);
const corrupt=Buffer.from(bytes),central=corrupt.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));assert(central>0);corrupt.writeUInt32LE(0x7fffffff,central+24);assert.throws(()=>validateWorkbook(corrupt,corrupt.length),WorkbookValidationError);
(async()=>{
 let calls=[],payload=bytes,expected=bytes.length,wrongPath=false,readError=false,finishError=false;
 const rpc=async(name,args)=>{calls.push([name,args]);return name.includes("claim")?{operation_id:op,claim_id:args.p_claim,storage_path:wrongPath?"a.xlsx":path,expected_bytes:expected}:!finishError;};
 const openObject=async(bucket,name)=>{calls.push(["download",bucket,name]);if(readError)throw Error("private storage detail");return (async function*(){yield payload.subarray(0,20);yield payload.subarray(20);})();};
 const run=()=>validateStagedUpload({rpc,openObject},op);
 assert.deepEqual(await run(),{operationId:op,status:"validated"});
 assert.deepEqual(calls.map(c=>c[0]),["amimaper_claim_upload_validation","download","amimaper_finish_upload_validation"]);
 assert.equal(calls[2][1].p_count,2);assert.match(calls[2][1].p_digest,/^[0-9a-f]{64}$/);
 calls=[];wrongPath=true;await assert.rejects(run(),/CLAIM_UNCONFIRMED/);assert.equal(calls.length,1);
 wrongPath=false;calls=[];expected=bytes.length-1;assert.equal((await run()).status,"rejected");assert.equal(calls[2][1].p_digest,null);
 expected=bytes.length;readError=true;calls=[];assert.equal((await run()).status,"needs_review");assert.equal(calls[2][1].p_count,null);
 readError=false;finishError=true;calls=[];await assert.rejects(run(),/VALIDATION_RESULT_UNCONFIRMED/);assert.equal(calls.length,3);
 console.log("PASS bounded workbook ZIP preflight, inventory parity, scoped server validation and uncertain result handling");
})().catch(e=>{console.error(e);process.exitCode=1;});
