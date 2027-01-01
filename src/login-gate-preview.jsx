import React,{useEffect,useRef,useState} from "react";

// Loopback-only preview. Auth SDK performs verification; server gate
// independently decides whether business access is allowed.
export default function LoginGatePreview({state,client,busy,onContinue,onCancel}){
 const [factors,setFactors]=useState([]),[factor,setFactor]=useState(""),[code,setCode]=useState(""),[message,setMessage]=useState(""),[working,setWorking]=useState(false);
 const pending=useRef(false),mounted=useRef(false);
 useEffect(()=>{
  mounted.current=true;
  if(state==="mfa_required"){
   setMessage("등록된 인증 앱을 확인하는 중입니다.");
   client.auth.mfa.listFactors().then(({data,error})=>{
    if(!mounted.current)return;
    if(error)throw Error("Factors unavailable");
    const list=(data?.totp||[]).filter(f=>f.status==="verified");
    setFactors(list);setFactor(list[0]?.id||"");
    setMessage(list.length?"인증 앱의 6자리 코드를 입력하세요.":"등록된 인증 앱이 없습니다. 관리자에게 문의하세요.");
   }).catch(()=>{if(mounted.current)setMessage("인증 앱을 확인할 수 없습니다. 다시 로그인해주세요.");});
  }
  return()=>{mounted.current=false;};
 },[state,client]);
 const submit=async e=>{
  e.preventDefault();
  if(pending.current||busy||!factors.some(f=>f.id===factor)||!/^\d{6}$/.test(code))return;
  pending.current=true;setWorking(true);setMessage("");const input=code;setCode("");
  try{
   const {error}=await client.auth.mfa.challengeAndVerify({factorId:factor,code:input});
   if(error)throw Error("Verification failed");
   if(mounted.current)await onContinue();
  }catch{if(mounted.current)setMessage("OTP 인증 실패 · 다시 입력해주세요.");}
  finally{pending.current=false;if(mounted.current)setWorking(false);}
 };
 const field={width:"100%",boxSizing:"border-box",padding:"10px",border:"1px solid #d0d7de",borderRadius:8,margin:"8px 0",fontSize:16};
 const button={width:"100%",padding:"10px",marginTop:8,borderRadius:20,border:"none",background:"#0879db",color:"white",fontWeight:700};
 return <section aria-label="추가 로그인 인증">
  {state==="mfa_required"?<form onSubmit={submit}>
   <h3 style={{fontSize:17}}>관리자 OTP 인증</h3>
   {factors.length>0&&<>
    <label htmlFor="login-otp-factor">인증 앱</label>
    <select id="login-otp-factor" style={field} value={factor} disabled={working||busy} onChange={e=>setFactor(e.target.value)}>{factors.map(f=><option key={f.id} value={f.id}>{f.friendly_name||"인증 앱"}</option>)}</select>
    <label htmlFor="login-otp-code">로그인 OTP 코드</label>
    <input id="login-otp-code" type="text" inputMode="numeric" autoComplete="one-time-code" style={field} value={code} maxLength={6} disabled={working||busy} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,""))}/>
    <button type="submit" style={button} disabled={working||busy||code.length!==6||!factor}>OTP 인증 후 로그인</button>
   </>}
  </form>:<><h3 style={{fontSize:17}}>{state==="password_change_required"?"최초 비밀번호 변경 필요":"계정 검토 필요"}</h3><p>{state==="password_change_required"?"비밀번호 변경이 완료되기 전에는 지도에 접근할 수 없습니다. 현재 테스트 화면에서는 비밀번호 변경을 지원하지 않습니다.":"계정 처리 상태 확인이 필요합니다. 관리자에게 문의하세요."}</p></>}
  <p role="status" aria-live="polite" style={{fontSize:13}}>{message}</p>
  <button type="button" style={{...button,background:"#596575"}} disabled={working||busy} onClick={onCancel}>로그인 취소</button>
 </section>;
}
