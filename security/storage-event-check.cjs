const assert=require("node:assert/strict"),XLSX=require("xlsx");
const {eventFiles,createHandler}=require("./storage-event-candidate.cjs");
const row=name=>({bucket_id:"excels",name});
const event={schema:"storage",table:"objects",type:"UPDATE",old_record:row("a.xlsx"),record:row("geoCache_b.xlsx.json")};
assert.deepEqual(eventFiles(event),["a.xlsx","b.xlsx"]);
const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([["계기번호","주소","위도","경도"],["001","가상",36,127]]),"test");
const workbook=XLSX.write(w,{type:"buffer",bookType:"xlsx"});
(async()=>{
 let g=0,release,entered;const wait=new Promise(r=>release=r),started=new Promise(r=>entered=r);let reads=0;
 const secret="fixture-only-secret-32-characters-long";
 const handler=createHandler({secret,snapshot:async()=>{if(++reads===1){entered();await wait;}return {workbook,cache:null};},rpc:async(name,args)=>{if(name==="amimaper_begin_inventory")return ++g;if(args.p_generation!==g)throw Error("Stale generation");}});
 const e={...event,old_record:null,record:row("a.xlsx")};
 await assert.rejects(handler("wrong",e),/Unauthorized/);
 const first=handler(secret,e);await started;await handler(secret,e);release();await assert.rejects(first,/Stale generation/);
 console.log("PASS Storage event generation race");
})().catch(e=>{console.error(e);process.exitCode=1;});
