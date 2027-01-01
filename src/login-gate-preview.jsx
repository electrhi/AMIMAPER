import React,{useEffect,useRef,useState} from "react";

// Loopback-only preview. Auth SDK performs verification; server gate
// independently decides whether business access is allowed.
export default function LoginGatePreview({state,client,busy,onContinue,onCancel}){
 const [factors,setFactors]=useState([]),[factor,setFactor]=useState(""),[code,setCode]=useState(""),[message,setMessage]=useState(""),[working,setWorking]=useState(false);
 const pending=useRef(false),mounted=useRef(false);
 const newPassword=useRef(null),confirmation=useRef(null);
 const [uncertain,setUncertain]=useState(false);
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
 const changePassword=async e=>{
  e.preventDefault();
  if(pending.current||busy||uncertain)return;
  const password=newPassword.current?.value||"";
  if(password.length<16||new TextEncoder().encode(password).length>64||/^[0-9a-f]{48}$/i.test(password)||password!==confirmation.current?.value){
   setMessage("새 비밀번호 16자 이상, UTF-8 64바이트 이하 및 확인값을 확인하세요.");return;
  }
  pending.current=true;setWorking(true);setUncertain(true);setMessage("");
  newPassword.current.value="";confirmation.current.value="";
  try{
   const verified=await client.auth.getUser();
   const {data,error}=await client.auth.getSession();
   if(verified.error||error||!data?.session||data.session.user.id!==verified.data?.user?.id)throw Error();
   const operationId=crypto.randomUUID();
   const result=await fetch("http://127.0.0.1:54325/first-login",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+data.session.access_token},body:JSON.stringify({operationId,password}),cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(20000)});
   const body=await result.json();
   if(!result.ok||body?.ok!==true||body.operationId!==operationId)throw Error();
   // Never enter the map with the initial session. Explicit user action
   // returns to the login form through existing logout/reload cleanup.
   if(mounted.current)setMessage("비밀번호 변경 완료 · 로그아웃 후 새 비밀번호로 로그인하세요.");
  }catch{if(mounted.current)setMessage("비밀번호 변경 결과 미확인 · 자동 재시도하지 마세요. 관리자에게 문의하세요.");}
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
  </form>:state==="password_change_required"?<form onSubmit={changePassword}>
   <h3 style={{fontSize:17}}>최초 비밀번호 변경 필요</h3>
   <p style={{fontSize:13}}>새 비밀번호를 설정한 후 다시 로그인해주세요.</p>
   <label htmlFor="first-login-password">최초 로그인 새 비밀번호</label>
   <input id="first-login-password" ref={newPassword} type="password" autoComplete="new-password" style={field} disabled={working||busy||uncertain}/>
   <label htmlFor="first-login-confirm">최초 로그인 새 비밀번호 확인</label>
   <input id="first-login-confirm" ref={confirmation} type="password" autoComplete="new-password" style={field} disabled={working||busy||uncertain}/>
   <button type="submit" style={button} disabled={working||busy||uncertain}>최초 비밀번호 변경</button>
  </form>:<><h3 style={{fontSize:17}}>계정 검토 필요</h3><p>계정 처리 상태 확인이 필요합니다. 관리자에게 문의하세요.</p></>}
  <p role="status" aria-live="polite" style={{fontSize:13}}>{message}</p>
  <button type="button" style={{...button,background:"#596575"}} disabled={working||busy} onClick={onCancel}>로그인 취소</button>
 </section>;
}
