export function createAuthMapProfile(client) {
 async function profile() {
  const verified=await client.auth.getUser();
  if(verified.error||!verified.data?.user)throw Error("Authentication required");
  const {data,error}=await client.rpc("amimaper_auth_profile");
  if(error)throw error;
  if(!Array.isArray(data)||data.length!==1||!data[0].id)throw Error("Linked profile required");
  const {id,data_file,worker_type,can_view_others,Group,category,info}=data[0];
  if(typeof data_file!=="string"||!data_file.trim()||/^(null|none|-)$/i.test(data_file.trim()))throw Error("Assigned file required");
  return {id,data_file,worker_type,can_view_others,Group,category,info};
 }
 async function download(cache=false){
  const p=await profile();
  const name=cache?"geoCache_"+p.data_file+".json":p.data_file;
  const {data,error}=await client.storage.from("excels").download(name);
  if(error)throw error;
  return data;
 }
 async function read(table){
  if(!["meters","custom_markers"].includes(table))throw Error("Unsupported table");
  const p=await profile();
  const rows=[];
  const pageSize=500;
  for(let offset=0;;offset+=pageSize){
   let query=client.from(table).select("*").eq("data_file",p.data_file);
   query=table==="meters"?query.order("meter_id").order("address"):query.order("id");
   const {data,error}=await query.range(offset,offset+pageSize-1);
   if(error)throw error;
   if(!Array.isArray(data))throw Error("Invalid map response");
   rows.push(...data);
   if(data.length<pageSize)break;
  }
  return rows;
 }
 return {profile,download,read};
}
