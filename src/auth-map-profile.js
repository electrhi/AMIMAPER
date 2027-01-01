export function createAuthMapProfile(client) {
 async function profile({allowUnassignedAdmin=false}={}) {
  const verified=await client.auth.getUser();
  if(verified.error||!verified.data?.user)throw Error("Authentication required");
  const {data,error}=await client.rpc("amimaper_auth_profile");
  if(error)throw error;
  if(!Array.isArray(data)||data.length!==1||!data[0].id)throw Error("Linked profile required");
  const {id,data_file,worker_type,can_view_others,Group,category,info}=data[0];
  const unassigned = data_file==null || (typeof data_file==="string" && /^(|empty|null|none|-)$/i.test(data_file.trim()));
  if (!(allowUnassignedAdmin && worker_type==="관리자" && unassigned) && (typeof data_file!=="string"||!data_file.trim()||/^(null|none|-)$/i.test(data_file.trim())))throw Error("Assigned file required");
  return {id,data_file,worker_type,can_view_others,Group,category,info,auth_user_id:verified.data.user.id};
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

// Actual map preview is intentionally limited to supported explicit worker roles.
export async function verifiedWorkerMapProfile(client, expected=null) {
 const p=await createAuthMapProfile(client).profile();
 return validateWorkerProfile(p,expected);
}
function validateWorkerProfile(p,expected) {
 if(!["계기작업자","모뎀작업자","개통"].includes(p.worker_type))throw Error("Worker role not supported in isolated map preview");
 if(p.worker_type==="개통" && (p.can_view_others===true || String(p.can_view_others).toLowerCase()==="y"))throw Error("Ambiguous legacy role");
 if(/^(empty|null|none|-)$/i.test(p.data_file.trim()))throw Error("Assigned file required");
 if(expected&&["auth_user_id","id","data_file","worker_type","can_view_others","Group","category","info"].some(key=>p[key]!==expected[key]))throw Error("Profile changed; sign in again");
 return p;
}

// Bind an overlay to the exact verified map profile without storing identity in DOM attributes.
const popupProfiles = new WeakMap();
export function bindAuthenticatedPopup(popup, profile) {
 popupProfiles.set(popup, Object.freeze({...profile}));
}
export function authenticatedPopupProfile(popup) {
 return popupProfiles.get(popup) || null;
}

// Read-only administrator preview: exact server role, no assigned workbook.
export async function verifiedActiveMapProfile(client, expected=null) {
 const p=await createAuthMapProfile(client).profile({allowUnassignedAdmin:true});
 if(p.worker_type!=="관리자")return validateWorkerProfile(p,expected);
 if(p.data_file!=null && !/^(|empty)$/i.test(String(p.data_file).trim()))throw Error("Assigned administrator map not supported in preview");
 if(expected&&["auth_user_id","id","data_file","worker_type","can_view_others","Group","category","info"].some(key=>p[key]!==expected[key]))throw Error("Profile changed; sign in again");
 return p;
}
