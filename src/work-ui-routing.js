import {createWorkRpcPreview} from "./work-rpc-preview.js";
export function createWorkUiRouting({enabled=false,client,legacy}) {
 const secure=enabled?createWorkRpcPreview(client,true):null;
 return {
  saveStatus(file,rows,status,noCoord=false){return secure?secure.saveStatus(file,rows,status,noCoord):legacy.saveStatus(file,rows,status,noCoord);},
  writeMarker(file,marker){return secure?secure.writeMarker(file,marker):legacy.writeMarker(file,marker);},
  deleteMarker(file,id){return secure?secure.deleteMarker(file,id):legacy.deleteMarker(file,id);},
  async adminLocations(){
   if(!secure)return legacy.adminLocations();
   const result=await secure.adminLocations();
   if(!Array.isArray(result))throw Error("Invalid location response");
   const rows=[],allowedUserIds=new Set(),workerTypeByUser=new Map();
   for(const row of result){
    const uid=String(row?.user_id??"").trim(),role=String(row?.worker_type??"").trim();
    if(!uid||!role||role.toUpperCase()==="NULL"||role==="관리자")continue;
    rows.push(row);
    allowedUserIds.add(uid);
    if(!workerTypeByUser.has(uid))workerTypeByUser.set(uid,role);
   }
   return {rows,allowedUserIds,workerTypeByUser};
  }
 };
}
