import React, { useState } from "react";
import WorkPreviewPanel from "./work-preview-panel.jsx";
import { invokePreviewAdmin, signOutPreview } from "./auth-session.js";

export default function AuthPreviewPanel({ onExit }) {
  const [action, setAction] = useState("create");
  const [id, setId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (action === "delete" && !window.confirm("가상 테스트 계정을 삭제하시겠습니까?")) return;
    setBusy(true);
    try {
      const body = { action };
      if (action !== "create") body.id = id.trim();
      if (action === "create" || action === "update") body.email = email.trim();
      if (action === "create" || action === "reset_password") body.password = password;
      const result = await invokePreviewAdmin(body);
      setMessage(result.id ? "생성 완료: " + result.id : "처리 완료");
    } catch { setMessage("처리 실패: 서버 설정 및 관리자 MFA를 확인하세요."); }
    finally { setPassword(""); setBusy(false); }
  }
  return <section style={{maxWidth:360,margin:"24px auto",padding:16}}>
    <h3>신규 인증 테스트</h3>
    <p>인증 확인 완료. 업무 데이터 접근은 차단되어 있습니다.</p>
    {import.meta.env.VITE_AMIMAPER_AUTH_ADMIN_PREVIEW === "true" && <form onSubmit={submit}>
      <select value={action} onChange={e=>{setAction(e.target.value);setPassword("");}}>
        <option value="create">가상 계정 생성</option><option value="update">이메일 수정</option>
        <option value="reset_password">비밀번호 재설정</option><option value="delete">가상 계정 삭제</option>
      </select>
      {action !== "create" && <input required placeholder="Auth UUID" value={id} onChange={e=>setId(e.target.value)}/>}
      {(action === "create" || action === "update") && <input required type="email" placeholder="가상 이메일" value={email} onChange={e=>setEmail(e.target.value)}/>}
      {(action === "create" || action === "reset_password") && <input required type="password" minLength={16} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/>}
      <button disabled={busy}>실행</button><p role="status">{message}</p>
    </form>}
    {import.meta.env.VITE_AMIMAPER_WORK_RPC_PREVIEW === "true" && <WorkPreviewPanel />}
    <button disabled={busy} onClick={async()=>{try{await signOutPreview();onExit();}catch{setMessage("로그아웃 실패");}}}>로그아웃</button>
    <p role="status">{message}</p>
  </section>;
}
