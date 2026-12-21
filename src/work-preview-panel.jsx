import React,{useState} from "react";
import {getWorkPreviewClient} from "./auth-session.js";
import {createAuthMapProfile} from "./auth-map-profile.js";
import {createWorkUiRouting} from "./work-ui-routing.js";
export default function WorkPreviewPanel(){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [file,setFile]=useState("fixture.xlsx"),[meter,setMeter]=useState("001"),[address,setAddress]=useState("가상"),[status,setStatus]=useState("완료"),[noCoord,setNoCoord]=useState(false);
 const [id,setId]=useState("00000000-0000-4000-8000-000000000001"),[lat,setLat]=useState("36"),[lng,setLng]=useState("127"),[memo,setMemo]=useState("가상 테스트");
 async function run(action){
  if(busy)return;
  setBusy(true);setMessage("");
  try{
   const client=getWorkPreviewClient();
   const api=createWorkUiRouting({enabled:true,client});
   const reads=createAuthMapProfile(client);
   if(action==="profile"){const p=await reads.profile();setFile(p.data_file);setMessage("프로필 확인 완료");return;}
   if(action==="read"){const rows=await reads.read("meters");setMessage("계기 조회 완료: "+rows.length);return;}
   if(action==="download"){const blob=await reads.download();setMessage("엑셀 다운로드 확인: "+blob.size+" bytes");return;}
   if(action==="status")await api.saveStatus(file,[{meter_id:meter,address,lat:noCoord?null:Number(lat),lng:noCoord?null:Number(lng)}],status,noCoord);
   if(action==="write")await api.writeMarker(file,{id,lat:Number(lat),lng:Number(lng),text:memo});
   if(action==="delete")await api.deleteMarker(file,id);
   if(action==="locations")await api.adminLocations();
   setMessage("RPC 처리 완료");
  }catch{setMessage("RPC 처리 실패 (기존 DB 요청으로 전환하지 않음)");}
  finally{setBusy(false);}
 }
 return <fieldset disabled={busy}><legend>격리 업무 RPC 테스트</legend>
 <button onClick={()=>run("profile")}>할당 프로필 확인</button><button onClick={()=>run("read")}>할당 계기 조회</button><button onClick={()=>run("download")}>할당 엑셀 확인</button>
 <label>파일<input value={file} onChange={e=>setFile(e.target.value)}/></label>
 <label>계기번호<input value={meter} onChange={e=>setMeter(e.target.value)}/></label>
 <label>주소<input value={address} onChange={e=>setAddress(e.target.value)}/></label>
 <label>위도<input type="number" step="any" value={lat} onChange={e=>setLat(e.target.value)}/></label>
 <label>경도<input type="number" step="any" value={lng} onChange={e=>setLng(e.target.value)}/></label>
 <label>미좌표<input type="checkbox" checked={noCoord} onChange={e=>setNoCoord(e.target.checked)}/></label>
 <select aria-label="작업 상태" value={status} onChange={e=>setStatus(e.target.value)}>{["완료","교체","불가","미방문"].map(s=><option key={s}>{s}</option>)}</select>
 <button onClick={()=>run("status")}>테스트 상태 저장</button>
 <label>마커 UUID<input value={id} onChange={e=>setId(e.target.value)}/></label>
 <label>메모<input value={memo} onChange={e=>setMemo(e.target.value)}/></label>
 <button onClick={()=>run("write")}>테스트 마커 저장</button><button onClick={()=>run("delete")}>테스트 마커 삭제</button><button onClick={()=>run("locations")}>테스트 위치 조회</button>
 <p role="status">{message}</p></fieldset>;
}
