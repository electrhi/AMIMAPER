// All queries are restricted to the assigned workbook. Count is used only
// to finish paging correctly even when PostgREST max_rows is below our limit.
export async function readMeterStatusRows(client,file,ids=null) {
 if(typeof file!=="string"||!file.trim())throw Error("할당 파일 없음");
 const groups=ids===null?[null]:Array.from({length:Math.ceil(ids.length/100)},(_,i)=>ids.slice(i*100,i*100+100));
 const rows=[];
 for(const group of groups){
  let lastId=null,total=null,seen=0;
  while(true){
   let q=client.from("meters").select("id,meter_id,status,updated_at",lastId===null?{count:"exact"}:undefined)
    .eq("data_file",file).order("id",{ascending:true}).limit(1000);
   if(group)q=q.in("meter_id",group);
   if(lastId!==null)q=q.gt("id",lastId);
   const {data,error,count}=await q;
   if(error)throw error;
   if(!Array.isArray(data))throw Error("계기 상태 응답 오류");
   if(lastId===null&&Number.isInteger(count)&&count>=0)total=count;
   if(!data.length)break;
   const nextId=data[data.length-1].id;
   if(!Number.isInteger(nextId)||(lastId!==null&&nextId<=lastId))throw Error("계기 상태 페이지 조회가 진행되지 않았습니다.");
   rows.push(...data);seen+=data.length;lastId=nextId;
   if(total!==null&&seen>=total)break;
  }
 }
 return rows;
}
