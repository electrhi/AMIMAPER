// Server-only conservative ZIP32/XLSX preflight. No extraction or network.
// This is a staging candidate; uncommon ZIP variants are rejected intentionally.
const {inflateRawSync,crc32}=require("node:zlib");
const XLSX=require("xlsx");
const {inventoryFromWorkbook}=require("./inventory-import.cjs");
const MAX_BYTES=50*1024*1024,MAX_EXPANDED=128*1024*1024,MAX_ENTRY=32*1024*1024;
class WorkbookValidationError extends Error { constructor(){super("INVALID_WORKBOOK");this.name="WorkbookValidationError";} }
function requireValid(ok){if(!ok)throw new WorkbookValidationError();}
function preflightZip(b){
 requireValid(Buffer.isBuffer(b)&&b.length>=22&&b.length<=MAX_BYTES);
 // Find a single end record with the exact comment length.
 let end=-1;for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--){if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){end=i;break;}}
 requireValid(end>=0&&b.readUInt16LE(end+4)===0&&b.readUInt16LE(end+6)===0);
 const count=b.readUInt16LE(end+10),size=b.readUInt32LE(end+12),start=b.readUInt32LE(end+16);
 requireValid(count>0&&count<=4096&&b.readUInt16LE(end+8)===count&&start+size===end);
 let pos=start,total=0;const names=new Set(),spans=[];
 for(let i=0;i<count;i++){
  requireValid(pos+46<=end&&b.readUInt32LE(pos)===0x02014b50);
  const flags=b.readUInt16LE(pos+8),method=b.readUInt16LE(pos+10),crc=b.readUInt32LE(pos+16),compressed=b.readUInt32LE(pos+20),expanded=b.readUInt32LE(pos+24);
  const nl=b.readUInt16LE(pos+28),el=b.readUInt16LE(pos+30),cl=b.readUInt16LE(pos+32),local=b.readUInt32LE(pos+42);
  requireValid(nl>0&&pos+46+nl+el+cl<=end&&b.readUInt16LE(pos+34)===0&&!(flags&~0x080e)&&[0,8].includes(method)&&expanded<=MAX_ENTRY);
  total+=expanded;requireValid(total<=MAX_EXPANDED);
  const raw=b.subarray(pos+46,pos+46+nl),name=new TextDecoder("utf-8",{fatal:true}).decode(raw);
  requireValid(!names.has(name)&&!name.includes("\\")&&!name.includes("\0")&&!name.startsWith("/")&&!name.split("/").some(v=>v===".."||v==="." )&&!/^[A-Za-z]:/.test(name));
  names.add(name);
  requireValid(local+30<=start&&b.readUInt32LE(local)===0x04034b50&&b.readUInt16LE(local+6)===flags&&b.readUInt16LE(local+8)===method);
  const lnl=b.readUInt16LE(local+26),lel=b.readUInt16LE(local+28),offset=local+30+lnl+lel;
  requireValid(lnl===nl&&offset+compressed<=start&&raw.equals(b.subarray(local+30,local+30+lnl)));
  let last=offset+compressed;
  if(flags&8){
   if(last+4<=start&&b.readUInt32LE(last)===0x08074b50)last+=4;
   requireValid(last+12<=start&&b.readUInt32LE(last)===crc&&b.readUInt32LE(last+4)===compressed&&b.readUInt32LE(last+8)===expanded);last+=12;
  }else requireValid(b.readUInt32LE(local+14)===crc&&b.readUInt32LE(local+18)===compressed&&b.readUInt32LE(local+22)===expanded);
  spans.push([local,last]);
  const packed=b.subarray(offset,offset+compressed);
  let bytes;
  if(method===0){requireValid(compressed===expanded);bytes=packed;}
  else {const out=inflateRawSync(packed,{maxOutputLength:Math.max(1,expanded),info:true});requireValid(out.engine.bytesWritten===compressed);bytes=out.buffer;}
  requireValid(bytes.length===expanded&&crc32(bytes)===crc);
  if(/\.(xml|rels)$/i.test(name)){
   // Ordinary XLSX XML is UTF-8; disallow DTD/entity declarations and NULs.
   const xml=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
   requireValid(!xml.includes("\0")&&!/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml));
  }
  pos+=46+nl+el+cl;
 }
 spans.sort((a,b)=>a[0]-b[0]);requireValid(pos===end&&spans[0][0]===0);
 for(let i=1;i<spans.length;i++)requireValid(spans[i-1][1]===spans[i][0]);
 requireValid(spans[spans.length-1][1]===start);
 requireValid(names.has("[Content_Types].xml")&&names.has("_rels/.rels")&&names.has("xl/workbook.xml")&&[...names].some(v=>/^xl\/worksheets\/[^/]+\.xml$/.test(v)));
 return {entries:count,expandedBytes:total};
}
function validateWorkbook(bytes,expectedBytes){
 try{
  requireValid(Number.isSafeInteger(expectedBytes)&&expectedBytes===bytes.length);
  preflightZip(bytes);
  const wb=XLSX.read(bytes,{type:"buffer"});
  requireValid(wb.SheetNames.length>0&&wb.SheetNames.length<=64);
  let cells=0;
  for(const name of wb.SheetNames){
   const sheet=wb.Sheets[name];if(!sheet?.["!ref"])continue;
   const range=XLSX.utils.decode_range(sheet["!ref"]);
   requireValid(range.s.r>=0&&range.s.c>=0&&range.e.r>=range.s.r&&range.e.c>=range.s.c&&range.e.r<=100000&&range.e.c<=255);
   cells+=(range.e.r-range.s.r+1)*(range.e.c-range.s.c+1);requireValid(cells<=2000000);
  }
  // Keep the existing inventory normalization/validation unchanged.
  const inventory=inventoryFromWorkbook(bytes);
  requireValid(inventory.length>0&&inventory.length<=100000);
  return {inventoryCount:inventory.length};
 }catch{throw new WorkbookValidationError();}
}
module.exports={validateWorkbook,WorkbookValidationError,MAX_BYTES};
