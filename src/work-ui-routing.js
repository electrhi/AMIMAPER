import {createWorkRpcPreview} from "./work-rpc-preview.js";
export function createWorkUiRouting({enabled=false,client,legacy}) {
 const secure=enabled?createWorkRpcPreview(client,true):null;
 return {
  saveStatus(file,rows,status,noCoord=false){return secure?secure.saveStatus(file,rows,status,noCoord):legacy.saveStatus(file,rows,status,noCoord);},
  writeMarker(file,marker){return secure?secure.writeMarker(file,marker):legacy.writeMarker(file,marker);},
  deleteMarker(file,id){return secure?secure.deleteMarker(file,id):legacy.deleteMarker(file,id);},
  adminLocations(){return secure?secure.adminLocations():legacy.adminLocations();}
 };
}
