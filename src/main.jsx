import {createWorkUiRouting} from "./work-ui-routing.js";
import React, { useEffect, useState, useRef } from "react";
import ReactDOM from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import * as XLSX from "xlsx";
import AuthPreviewPanel from "./auth-preview-panel.jsx";
import LoginGatePreview from "./login-gate-preview.jsx";
import { signInPreview, restorePreviewSession, subscribePreviewSession, signOutPreview, AUTH_MAP_PREVIEW, LEGACY_ID_PREVIEW, LOGIN_GATE_PREVIEW, getWorkPreviewClient } from "./auth-session.js";
import { createAdminAssignmentPreview } from "./admin-assignment-preview.js";
import { stageAdminWorkbook, readAdminUploadProgress } from "./admin-upload-preview.js";
import { verifiedWorkerMapProfile, verifiedActiveMapProfile, bindAuthenticatedPopup } from "./auth-map-profile.js";
import { invalidateExcelCache } from "./excel-cache.js";
const AUTH_PREVIEW = import.meta.env.VITE_AMIMAPER_AUTH_PREVIEW === "true";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;
const KAKAO_KEY = import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY;
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// ✅ 운영 화면에서 브라우저 콘솔에 DEBUG/WARN 로그가 보이지 않도록 기본 비활성화
//    필요 시 아래 값을 true로 바꾸면 기존 로그를 다시 확인할 수 있습니다.
const APP_DEBUG = false;
const debugLog = (...args) => {
  if (APP_DEBUG) console.log(...args);
};
const debugWarn = (...args) => {
  if (APP_DEBUG) console.warn(...args);
};
const debugError = (...args) => {
  if (APP_DEBUG) console.error(...args);
};
const debugCount = (...args) => {
  if (APP_DEBUG) console.count(...args);
};
const debugGroupCollapsed = (...args) => {
  if (APP_DEBUG) console.groupCollapsed(...args);
};
const debugTable = (...args) => {
  if (APP_DEBUG) console.table(...args);
};
const debugGroupEnd = (...args) => {
  if (APP_DEBUG) console.groupEnd(...args);
};


// ✅ 계기번호 공통 정규화 함수 (모든 종류의 공백/제로폭문자 제거)
const normalizeMeterId = (id) =>
  String(id ?? "")
    // 일반 공백 + 탭 + 줄바꿈 + NBSP(0xA0) + 제로폭 공백들 제거
    .replace(/[\s\u00A0\u200B-\u200D\uFEFF]/g, "")
    .trim();

// ✅ 지도 팝업 개인정보 표시용. 원본 계기번호는 상태 갱신 및 클릭 복사에 사용합니다.
const maskPopupMeterId = (meterId) => {
  const id = normalizeMeterId(meterId);
  if (!id) return "";
  if (id.length < 3) return "*".repeat(id.length);
  const start = Math.floor((id.length - 3) / 2);
  return id.slice(0, start) + "***" + id.slice(start + 3);
};

// ✅ 마커 팝업 목록: 최대 10개 행을 표시하고, 나머지는 세로 스크롤로 조회합니다.
// 휴대폰에서 기본 스크롤바가 사라지는 경우에도 위치를 알 수 있도록 전용 스크롤 표시기를 둡니다.
const createPopupScrollableRows = () => {
  const wrapper = document.createElement("div");
  wrapper.style.cssText = "display:flex;align-items:stretch;gap:5px;width:100%;min-width:0;margin:3px 0;";

  const rows = document.createElement("div");
  rows.className = "amimap-popup-scroll-rows";
  rows.style.cssText = "flex:1;min-width:0;max-height:min(260px, max(80px, calc(72dvh - 210px)));overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:none;touch-action:pan-y;";
  rows.setAttribute("aria-label", "마커 목록 (위아래로 스크롤)");
  rows.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });
  rows.addEventListener("touchmove", (event) => event.stopPropagation(), { passive: true });

  const rail = document.createElement("div");
  rail.style.cssText = "position:relative;width:7px;flex:0 0 7px;border-radius:6px;background:#e2e8f0;visibility:hidden;";
  rail.setAttribute("aria-hidden", "true");

  const thumb = document.createElement("div");
  thumb.style.cssText = "position:absolute;left:0;right:0;top:0;border-radius:6px;background:#64748b;min-height:18px;";
  rail.appendChild(thumb);
  wrapper.appendChild(rows);
  wrapper.appendChild(rail);

  const syncScrollbar = () => {
    const scrollRange = rows.scrollHeight - rows.clientHeight;
    if (scrollRange <= 1) {
      rail.style.visibility = "hidden";
      return;
    }

    rail.style.visibility = "visible";
    const railHeight = rail.clientHeight;
    const thumbHeight = Math.min(railHeight, Math.max(18, (rows.clientHeight / rows.scrollHeight) * railHeight));
    const thumbTravel = Math.max(0, railHeight - thumbHeight);
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.transform = `translateY(${(rows.scrollTop / scrollRange) * thumbTravel}px)`;
  };

  const refresh = () => {
    // 실제 각 행 높이를 측정하므로 줄바꿈되는 계기 정보도 잘리지 않습니다.
    const rowHeights = Array.from(rows.children)
      .slice(0, 10)
      .reduce((height, node) => height + node.getBoundingClientRect().height, 0);
    // 작은 휴대폰 화면에서는 10행보다 더 적게 표시할 수 있습니다.
    const available = Math.max(80, Math.floor(window.innerHeight * 0.72 - 210));
    rows.style.maxHeight = `${Math.max(1, Math.min(Math.ceil(rowHeights), available))}px`;
    syncScrollbar();
  };

  rows.addEventListener("scroll", syncScrollbar, { passive: true });
  // 표시기를 눌러도 목록의 원하는 지점으로 이동할 수 있습니다.
  rail.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const bounds = rail.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientY - bounds.top) / Math.max(1, bounds.height)));
    rows.scrollTop = ratio * Math.max(0, rows.scrollHeight - rows.clientHeight);
    syncScrollbar();
  });

  return { wrapper, rows, refresh };
};

// 개통 계정의 마커 내부 표시 전용: MAC 최초 등장 순서, 그룹 내 M → S.
const getActivationMeterEntries = (uniqueMeters, list) => {
  const firstRowById = new Map();
  for (const row of list) {
    const id = String(row.meter_id || "");
    if (!firstRowById.has(id)) firstRowById.set(id, row);
  }

  const groups = new Map();
  const rank = (row) => row?.ms_role === "M" ? 0 : row?.ms_role === "S" ? 1 : 2;
  for (const id of uniqueMeters) {
    const row = firstRowById.get(id) || {};
    const mac = String(row.modem_mac ?? "").trim();
    const key = mac.toUpperCase();
    if (!groups.has(key)) groups.set(key, { label: mac || "모뎀MAC 미입력", entries: [] });
    groups.get(key).entries.push({ id, row });
  }

  return Array.from(groups.values()).flatMap(({ label, entries }) =>
    entries
      .sort((a, b) => rank(a.row) - rank(b.row))
      .map(({ id }, index) => ({ id, macHeading: index === 0 ? label : null }))
  );
};

// ✅ 상태 옵션(필터용)
const STATUS_OPTIONS = ["완료", "불가", "미방문"];

// ✅ 사용자 역할(권장: users.worker_type 컬럼 사용)
const USER_ROLE = {
  MODEM: "모뎀작업자",
  METER: "계기작업자",
  ADMIN: "관리자",
};

const resolveUserRole = (userRow) => {
  const raw = String(
    userRow?.worker_type ?? userRow?.user_type ?? userRow?.role ?? ""
  )
    .trim()
    .toLowerCase();

  if (raw === "관리자" || raw === "admin") return USER_ROLE.ADMIN;
  if (raw === "계기작업자" || raw === "meter" || raw === "meter_worker") {
    return USER_ROLE.METER;
  }
  if (raw === "모뎀작업자" || raw === "modem" || raw === "modem_worker") {
    return USER_ROLE.MODEM;
  }

  if (
    userRow?.can_view_others === true ||
    String(userRow?.can_view_others || "").toLowerCase() === "y"
  ) {
    return USER_ROLE.ADMIN;
  }

  return USER_ROLE.MODEM;
};

// ✅ 상태 정규화 / 역할별 표시 상태
const normalizeStatusValue = (status) => {
  const s = String(status ?? "").trim();
  return s || "미방문";
};

const getVisibleStatusByRole = (status, role) => {
  const s = normalizeStatusValue(status);

  // ✅ 상단 카운트/필터 UI는 기존 3개(완료/불가/미방문) 유지
  //    따라서 "교체"는 모든 역할에서 "미방문" 버킷으로 집계/필터링
  if (s === "교체") return "미방문";

  return s;
};


// ✅ 계기 타입 매핑(기존 renderMarkers 안에 있던 내용 그대로 이동)
const METER_MAPPING = {
  "17": "E-Type",
  "18": "E-Type",
  "19": "Adv-E",
  "25": "G-Type",
  "26": "G-Type",
  "27": "G-Type",
  "45": "G-Type",
  "46": "G-Type",
  "47": "G-Type",
  "01": "표준형",
  "03": "표준형",
  "14": "표준형",
  "15": "표준형",
  "34": "표준형",
  "35": "표준형",
  "51": "AMIGO",
  "52": "AMIGO",
  "53": "AMIGO",
  "54": "AMIGO",
  "55": "AMIGO",
  "56": "AMIGO",
  "57": "AMIGO",
};

// ✅ meter_id → 계기타입
const getMeterType = (meterId) => {
  const id = String(meterId ?? "");
  const mid = id.substring(2, 4); // 기존 로직 유지
  return METER_MAPPING[mid] || "확인필요";
};

// ✅ uuid 생성 (DB uuid id 용)
const genUUID = () => {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();

  const getRand = () => {
    if (window.crypto?.getRandomValues) {
      const a = new Uint8Array(1);
      window.crypto.getRandomValues(a);
      return a[0] / 255;
    }
    return Math.random();
  };

  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (getRand() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};


// ✅ debounce (300~500ms 권장)
const debounce = (fn, delay = 400) => {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
};

// ✅ 배열 chunk (Supabase in() 길이 대비)
const chunkArray = (arr, size = 500) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};






const FILE_STATUS_READY = "ready";
const FILE_STATUS_UPLOADED = "uploaded";
const FILE_STATUS_PROCESSING = "processing";
const FILE_STATUS_FAILED = "failed";

const toBool = (v) => {
  if (v === true || v === false) return v;
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "y" || s === "yes";
};

const sanitizeFileName = (name) => {
  const clean = String(name ?? "")
    .trim()
    .replace(/[^\w.\-가-힣]+/g, "_");
  return clean || `upload_${Date.now()}.xlsx`;
};

const hasUsableDataFile = (fileName) => {
  const s = String(fileName ?? "").trim();
  return !!s && s.toUpperCase() !== "EMPTY";
};

// ✅ 사용자 파일 배정 저장값 정규화
//    화면에서는 EMPTY 옵션을 그대로 보여주되, DB에는 "EMPTY" 문자열이 아니라 공백("")으로 저장
const normalizeAssignedFileValue = (fileName) => {
  const s = String(fileName ?? "").trim();
  return !s || s.toUpperCase() === "EMPTY" ? "" : s;
};

const getFileProgressPercent = (row, fallback = 0) => {
  const n = Number(row?.progress_pct);
  if (Number.isFinite(n)) {
    return Math.max(0, Math.min(100, Math.round(n)));
  }
  return fallback;
};

const isAssignableExcelFileName = (name) => {
  const s = String(name ?? "").trim();
  if (!s) return false;
  if (s.includes("/")) return false;
  if (!/\.xlsx$/i.test(s)) return false;
  if (/^geoCache_/i.test(s)) return false;
  return true;
};

function AdminPage({ currentUser, onBack }) {
  const readOnly = AUTH_MAP_PREVIEW;
  const verifyAdmin = async () => {
    if (!readOnly) return;
    const p=await verifiedActiveMapProfile(getWorkPreviewClient(),currentUser);
    if(p.worker_type!=="관리자")throw Error("관리자 권한이 필요합니다.");
  };
  const assignmentApi = readOnly ? createAdminAssignmentPreview(getWorkPreviewClient(),currentUser) : null;
  const [assignmentReady,setAssignmentReady] = useState(false);
  const [mfaFactors,setMfaFactors] = useState([]);
  const [mfaFactor,setMfaFactor] = useState("");
  const [mfaCode,setMfaCode] = useState("");
  const [assignmentMessage,setAssignmentMessage] = useState("");
  const [assignmentBusy,setAssignmentBusy] = useState(false);
  const assignmentBusyRef = useRef(false);
  const passwordResetPreview=readOnly && import.meta.env.VITE_AMIMAPER_PASSWORD_RESET_PREVIEW==="true";
  const uploadStagePreview=readOnly && import.meta.env.VITE_AMIMAPER_UPLOAD_STAGE_PREVIEW==="true";
  const [stageMessage,setStageMessage]=useState("");
  const [stageLookup,setStageLookup]=useState("");
  const [stageProgress,setStageProgress]=useState(null);
  const [stageProgressMessage,setStageProgressMessage]=useState("");
  const checkStageProgress=async()=>{
    if(!uploadStagePreview||!assignmentReady||assignmentBusyRef.current)return;
    const id=stageLookup.trim();
    setStageProgress(null);setStageProgressMessage("");
    assignmentBusyRef.current=true;setAssignmentBusy(true);
    try{setStageProgress(await readAdminUploadProgress(getWorkPreviewClient(),currentUser,id));}
    catch{setStageProgressMessage("가공 진행률을 확인할 수 없습니다. 작업 ID와 인증 상태를 확인하세요.");}
    finally{assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };
  const resetPasswordRef=useRef(null);
  const resetConfirmationRef=useRef(null);
  const [resetOperation,setResetOperation]=useState("");
  const [resetLookup,setResetLookup]=useState("");
  const [resetMessage,setResetMessage]=useState("");
  const [resetUncertain,setResetUncertain]=useState(false);
  const [resetTarget,setResetTarget]=useState("");
  const checkResetStatus=async()=>{
    if(!passwordResetPreview||!assignmentReady||assignmentBusyRef.current)return;
    const id=resetLookup.trim();
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){setResetMessage("올바른 작업 ID를 입력하세요.");return;}
    assignmentBusyRef.current=true;setAssignmentBusy(true);
    try{
      const status=await assignmentApi.resetStatus(id);
      setResetMessage(status==="completed"?"재설정 완료 확인":status==="pending_review"?"재설정 확인 필요 · 관리자 검토 중":"작업 기록 없음 · 재설정 여부 확인 필요");
      if(id===resetOperation&&status==="completed")setResetUncertain(false);
    }catch{setResetMessage("재설정 상태 조회 실패 · 인증 및 연결을 확인하세요.");}
    finally{assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };
  const submitPasswordReset=async(target)=>{
    if(!passwordResetPreview||!assignmentReady||assignmentBusyRef.current||resetUncertain)return;
    const password=resetPasswordRef.current?.value||"";
    const confirmation=resetConfirmationRef.current?.value||"";
    if(password.length<16||password.length>128||password!==confirmation){setResetMessage("새 비밀번호 16~128자 및 확인값을 확인하세요.");return;}
    if(!window.confirm(target+" 계정의 비밀번호를 재설정하시겠습니까? 기존 업무 세션은 차단됩니다."))return;
    if(resetPasswordRef.current)resetPasswordRef.current.value="";
    if(resetConfirmationRef.current)resetConfirmationRef.current.value="";
    const id=crypto.randomUUID();
    setResetOperation(id);setResetLookup(id);setResetTarget(target);setResetUncertain(true);
    assignmentBusyRef.current=true;setAssignmentBusy(true);
    try{await assignmentApi.resetPassword(target,password,id);setResetUncertain(false);setResetMessage("비밀번호 재설정 완료");}
    catch{setResetMessage("재설정 결과 미확인 · 작업 ID로 상태를 조회하세요. 자동 재시도하지 마세요.");}
    finally{assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };
  const refreshAssignmentMfa = async () => {
    if(!readOnly)return;
    if(assignmentBusyRef.current)return;
    assignmentBusyRef.current=true;setAssignmentBusy(true);
    setAssignmentReady(false);setMfaFactors([]);setMfaFactor("");setMfaCode("");
    try {
      if(await assignmentApi.ready()){setAssignmentReady(true);setAssignmentMessage("파일 배정 인증 완료");return;}
      const factors=await assignmentApi.factors();setMfaFactors(factors);setMfaFactor(factors[0]?.id||"");
      setAssignmentMessage(factors.length?"인증 앱의 6자리 코드를 입력하세요.":"등록된 인증 앱이 없습니다. 관리자 MFA 등록이 필요합니다.");
    } catch {setAssignmentMessage("관리자 인증 상태를 확인할 수 없습니다.");}
    finally {assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };
  useEffect(()=>{if(readOnly)void refreshAssignmentMfa();},[currentUser]);
  const unlockAssignment = async () => {
    if(assignmentBusyRef.current)return;
    assignmentBusyRef.current=true;setAssignmentBusy(true);
    try {await assignmentApi.unlock(mfaFactor,mfaCode);setAssignmentReady(true);setAssignmentMessage("파일 배정 인증 완료");}
    catch {setAssignmentReady(false);setAssignmentMessage("MFA 인증 실패");}
    finally {setMfaCode("");assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };
  const [users, setUsers] = useState([]);
  const [files, setFiles] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [savingUserId, setSavingUserId] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [editing, setEditing] = useState(null);
  const [searchText, setSearchText] = useState("");
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );
  const pollingTimerRef = useRef(null);
  const [uploadProgress, setUploadProgress] = useState({
    open: false,
    fileName: "",
    percent: 0,
    message: "",
    status: "idle",
    error: "",
  });

  const isMobileAdmin = viewportWidth <= 820;
  const isTabletAdmin = viewportWidth <= 1180;

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const dedupedFiles = React.useMemo(() => {
    const byName = new Map();
    for (const row of files || []) {
      const key = String(row?.file_name ?? row?.original_name ?? row?.id ?? "").trim();
      if (!key) continue;
      if (!byName.has(key)) byName.set(key, row);
    }
    return Array.from(byName.values());
  }, [files]);

  const readyFiles = React.useMemo(
    () =>
      dedupedFiles.filter((f) => {
        const fileName = String(f?.file_name ?? "").trim();
        if (!isAssignableExcelFileName(fileName)) return false;

        const status = String(f?.status ?? "").trim().toLowerCase();
        if (status === FILE_STATUS_READY) return true;
        if (f?.source === "bucket") return true;
        return getFileProgressPercent(f, 0) >= 100;
      }),
    [dedupedFiles]
  );

  const filteredUsers = React.useMemo(() => {
    const q = String(searchText ?? "").trim().toLowerCase();
    if (!q) return users;

    return users.filter((u) => {
      return [
        u?.id,
        u?.worker_type,
        u?.data_file,
        String(u?.category ?? ""),
        String(u?.Group ?? u?.group ?? ""),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [users, searchText]);

  const fileStats = React.useMemo(() => {
    const base = { total: dedupedFiles.length, ready: 0, processing: 0, failed: 0 };
    for (const row of dedupedFiles) {
      const status = String(row?.status ?? "").trim().toLowerCase();
      if (status === FILE_STATUS_FAILED) base.failed += 1;
      else if (status === FILE_STATUS_PROCESSING || status === FILE_STATUS_UPLOADED) base.processing += 1;
      else if (status === FILE_STATUS_READY || row?.source === "bucket" || getFileProgressPercent(row, 0) >= 100) {
        base.ready += 1;
      }
    }
    return base;
  }, [dedupedFiles]);

  const stopPolling = () => {
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopPolling();
  }, []);

  const fetchUsers = async () => {
    setLoadingUsers(true);
    try {
      await verifyAdmin();
      const { data, error } = await supabase
        .from("users")
        .select(readOnly ? "id,data_file,can_view_others,Group,category,worker_type,info" : "*")
        .neq("worker_type", "관리자")
        .order("id", { ascending: true });

      if (error) throw error;
      await verifyAdmin();
      setUsers(data || []);
    } catch (err) {
      debugError("[ADMIN][USERS] fetch 실패:", err.message);
      alert(`사용자 목록 조회 실패: ${err.message}`);
    } finally {
      setLoadingUsers(false);
    }
  };

  const fetchFiles = async () => {
    setLoadingFiles(true);
    try {
      await verifyAdmin();
      const [metaRes, storageRes] = await Promise.all([
        supabase
          .from("excel_files")
          .select("id,file_name,original_name,storage_path,status,uploaded_by,error_message,progress_pct,progress_message,created_at,updated_at,total_addresses,processed_addresses")
          .order("updated_at", { ascending: false })
          .order("created_at", { ascending: false }),
        supabase.storage.from("excels").list("", {
          limit: 1000,
          offset: 0,
          sortBy: { column: "name", order: "asc" },
        }),
      ]);

      if (metaRes.error) {
        debugWarn("[ADMIN][FILES][META] 조회 경고:", metaRes.error.message);
      }
      if (storageRes.error) throw storageRes.error;

      await verifyAdmin();
      const metaRows = metaRes.data || [];
      const storageRows = storageRes.data || [];

      const metaByName = new Map();
      for (const row of metaRows) {
        const key = String(row?.file_name ?? "").trim();
        if (!key) continue;
        if (!metaByName.has(key)) metaByName.set(key, row);
      }

      const bucketRows = storageRows
        .filter((item) => isAssignableExcelFileName(item?.name))
        .map((item) => {
          const fileName = String(item.name ?? "").trim();
          const meta = metaByName.get(fileName);
          return {
            id: meta?.id || `bucket:${fileName}`,
            file_name: fileName,
            original_name: meta?.original_name || fileName,
            storage_path: meta?.storage_path || fileName,
            status: String(meta?.status ?? FILE_STATUS_READY).trim().toLowerCase() || FILE_STATUS_READY,
            uploaded_by: meta?.uploaded_by ?? null,
            error_message: meta?.error_message || null,
            progress_pct: meta ? getFileProgressPercent(meta, 100) : 100,
            progress_message: meta?.progress_message || "버킷에서 확인됨",
            updated_at: meta?.updated_at || item.updated_at || item.created_at || null,
            created_at: meta?.created_at || item.created_at || null,
            source: "bucket",
          };
        });

      const bucketNameSet = new Set(bucketRows.map((row) => row.file_name));

      const pendingRows = metaRows
        .filter((row) => {
          const fileName = String(row?.file_name ?? "").trim();
          if (!isAssignableExcelFileName(fileName)) return false;
          return !bucketNameSet.has(fileName);
        })
        .map((row) => ({
          ...row,
          source: "meta",
        }));

      const merged = [...bucketRows, ...pendingRows].sort((a, b) => {
        const aTime = new Date(a?.updated_at || a?.created_at || 0).getTime();
        const bTime = new Date(b?.updated_at || b?.created_at || 0).getTime();
        return bTime - aTime;
      });

      setFiles(merged);
    } catch (err) {
      debugError("[ADMIN][FILES] fetch 실패:", err.message);
      alert(`파일 목록 조회 실패: ${err.message}`);
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    fetchUsers();
    fetchFiles();
  }, []);

  const openEdit = (row) => {
    if (readOnly && (!assignmentReady || assignmentBusyRef.current)) return;
    setEditing({
      originalId: row.id,
      originalProfile: readOnly ? {worker_type:row.worker_type,can_view_others:row.can_view_others??null,Group:row.Group??null,category:row.category??null} : null,
      id: row.id ?? "",
      password: row.password ?? "",
      data_file: row.data_file ?? "",
      can_view_others: toBool(row.can_view_others),
      category: row.category ?? "",
      Group: row.Group ?? row.group ?? "",
      worker_type: row.worker_type ?? USER_ROLE.MODEM,
    });
  };

  const saveUser = async () => {
    if(readOnly){
      if(!editing?.originalId||!assignmentReady||assignmentBusyRef.current)return;
      const parseNumber=v=>{if(v===""||v==null)return null;const n=Number(v);if(!Number.isSafeInteger(n))throw Error("Invalid number");return n;};
      assignmentBusyRef.current=true;setAssignmentBusy(true);setSavingUserId(editing.originalId);
      try {
        await assignmentApi.editProfile(editing.originalId,editing.originalProfile,{worker_type:editing.worker_type,can_view_others:!!editing.can_view_others,Group:parseNumber(editing.Group),category:parseNumber(editing.category)});
        setEditing(null);setAssignmentMessage("사용자 정보 수정 완료");await fetchUsers();
      } catch {setEditing(null);setAssignmentReady(false);setAssignmentMessage("사용자 정보 수정 실패 · 인증 및 최신 정보를 확인하세요.");await fetchUsers();}
      finally {setSavingUserId(null);assignmentBusyRef.current=false;setAssignmentBusy(false);}
      return;
    }
    if (!editing?.originalId) return;

    const nextId = String(editing.id ?? "").trim();
    if (!nextId) {
      alert("아이디는 비워둘 수 없습니다.");
      return;
    }

    setSavingUserId(editing.originalId);
    try {
      const payload = {
        id: nextId,
        password: String(editing.password ?? "").trim(),
        data_file: normalizeAssignedFileValue(editing.data_file),
        can_view_others: !!editing.can_view_others,
        category:
          editing.category === "" || editing.category == null
            ? null
            : Number(editing.category),
        Group:
          editing.Group === "" || editing.Group == null
            ? null
            : Number(editing.Group),
        worker_type: String(editing.worker_type ?? "").trim() || USER_ROLE.MODEM,
      };

      const { error } = await supabase
        .from("users")
        .update(payload)
        .eq("id", editing.originalId);

      if (error) throw error;

      await fetchUsers();
      setEditing(null);
      alert("사용자 정보가 저장되었습니다.");
    } catch (err) {
      debugError("[ADMIN][USERS] save 실패:", err.message);
      alert(`사용자 저장 실패: ${err.message}`);
    } finally {
      setSavingUserId(null);
    }
  };

  const assignFileQuickly = async (userId, fileName) => {
    if(readOnly){
      if(!assignmentReady||assignmentBusyRef.current)return;
      const row=users.find(u=>u.id===userId);if(!row)return;
      assignmentBusyRef.current=true;setAssignmentBusy(true);
      try {
        await assignmentApi.assign(userId,row.data_file??null,normalizeAssignedFileValue(fileName));
        setAssignmentMessage("파일 배정 완료");await fetchUsers();
      } catch {setAssignmentReady(false);setMfaCode("");setAssignmentMessage("파일 배정 실패 · 인증 및 최신 배정 상태를 확인하세요.");await fetchUsers();}
      finally {assignmentBusyRef.current=false;setAssignmentBusy(false);}
      return;
    }
    try {
      const { error } = await supabase
        .from("users")
        .update({ data_file: normalizeAssignedFileValue(fileName) })
        .eq("id", userId);

      if (error) throw error;
      await fetchUsers();
    } catch (err) {
      debugError("[ADMIN][ASSIGN] 실패:", err.message);
      alert(`파일 배정 실패: ${err.message}`);
    }
  };

  const startPolling = (fileName) => {
    stopPolling();

    pollingTimerRef.current = setInterval(async () => {
      try {
        const { data, error } = await supabase
          .from("excel_files")
          .select("file_name,status,error_message,progress_pct,progress_message,updated_at")
          .eq("file_name", fileName)
          .maybeSingle();

        if (error || !data) return;

        const status = String(data.status ?? FILE_STATUS_PROCESSING).trim().toLowerCase();
        const percent = getFileProgressPercent(data, 25);
        const message = String(data.progress_message ?? "가공 중...").trim() || "가공 중...";
        const errorText = String(data.error_message ?? "").trim();

        setUploadProgress((prev) => ({
          ...prev,
          open: true,
          status,
          fileName,
          percent: Math.max(prev.percent, percent),
          message,
          error: errorText,
        }));

        if (status === FILE_STATUS_READY || status === FILE_STATUS_FAILED) {
          stopPolling();
          fetchFiles();
        }
      } catch (err) {
        debugError("[ADMIN][POLL] 실패:", err.message);
      }
    }, 1200);
  };

  const closeUploadProgress = () => {
    if (uploading) return;
    setUploadProgress((prev) => ({
      ...prev,
      open: false,
    }));
  };

  const handleStageUpload = async () => {
    if(!uploadStagePreview||!assignmentReady||assignmentBusyRef.current||!selectedFile)return;
    if(!window.confirm("격리 환경에 원본만 임시 저장합니다. 가공 및 파일 배정은 실행하지 않습니다."))return;
    const id=crypto.randomUUID();
    setStageLookup(id);setStageProgress(null);setStageProgressMessage("");
    assignmentBusyRef.current=true;setAssignmentBusy(true);setUploading(true);setStageMessage("임시 업로드 중 · "+id);
    try {
      await stageAdminWorkbook(getWorkPreviewClient(),currentUser,selectedFile,id);
      setStageMessage("임시 업로드 완료 · 가공 및 배정 대기 · "+id);
    } catch {setStageMessage("임시 업로드 결과 미확인 · 작업 ID "+id+" · 관리자 확인 필요");}
    finally {setSelectedFile(null);const input=document.getElementById("admin-upload-input");if(input)input.value="";setUploading(false);assignmentBusyRef.current=false;setAssignmentBusy(false);}
  };

  const handleUpload = async () => {
    if (readOnly) return;
    if (!selectedFile) {
      alert("업로드할 엑셀 파일을 선택해주세요.");
      return;
    }

    if (!currentUser?.id) {
      alert("관리자 정보가 없습니다. 다시 로그인해주세요.");
      return;
    }

    setUploading(true);
    stopPolling();

    const safeOriginalName = sanitizeFileName(selectedFile.name);
    const incomingObjectName = `${Date.now()}_${safeOriginalName}`;
    const incomingPath = `incoming/${incomingObjectName}`;

    setUploadProgress({
      open: true,
      fileName: safeOriginalName,
      percent: 3,
      message: "업로드 준비 중...",
      status: FILE_STATUS_UPLOADED,
      error: "",
    });

    try {
      const { error: storageError } = await supabase.storage
        .from("excels")
        .upload(incomingPath, selectedFile, {
          cacheControl: "3600",
          upsert: true,
          contentType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });

      if (storageError) throw storageError;

      setUploadProgress((prev) => ({
        ...prev,
        percent: 15,
        message: "원본 업로드 완료",
        status: FILE_STATUS_UPLOADED,
      }));

      const { data, error: invokeError } = await supabase.functions.invoke(
        "process-excel-upload",
        {
          body: {
            action: "start",
            storagePath: incomingPath,
            fileName: safeOriginalName,
            originalName: selectedFile.name,
            uploadedBy: currentUser.id,
          },
        }
      );

      if (invokeError) throw invokeError;
      if (data?.success !== true) {
        throw new Error(data?.error || "엣지 함수 처리 실패");
      }

      setSelectedFile(null);
      const input = document.getElementById("admin-upload-input");
      if (input) input.value = "";

      setUploadProgress((prev) => ({
        ...prev,
        open: true,
        status: FILE_STATUS_PROCESSING,
        percent: Math.max(prev.percent, Number(data?.progress_pct ?? 18)),
        message: data?.message || "작업이 접수되었습니다. 백그라운드에서 계속 처리합니다.",
        error: "",
      }));

      await fetchFiles();
      startPolling(safeOriginalName);
    } catch (err) {
      debugError("[ADMIN][UPLOAD] 실패:", err.message);

      setUploadProgress((prev) => ({
        ...prev,
        open: true,
        status: FILE_STATUS_FAILED,
        message: "업로드 실패",
        error: err.message,
      }));
      await fetchFiles();
    } finally {
      setUploading(false);
    }
  };

  const getFileStatusMeta = (row) => {
    const status = String(row?.status ?? "").trim().toLowerCase();
    if (status === FILE_STATUS_FAILED) {
      return { label: "실패", chipBg: "rgba(239,68,68,0.12)", chipColor: "#b91c1c", border: "rgba(239,68,68,0.22)" };
    }
    if (status === FILE_STATUS_PROCESSING || status === FILE_STATUS_UPLOADED) {
      return { label: "처리 중", chipBg: "rgba(59,130,246,0.12)", chipColor: "#1d4ed8", border: "rgba(59,130,246,0.24)" };
    }
    return { label: "준비 완료", chipBg: "rgba(16,185,129,0.12)", chipColor: "#047857", border: "rgba(16,185,129,0.24)" };
  };

  const shellBg = {
    minHeight: "100vh",
    background: "linear-gradient(180deg, #f3f6fb 0%, #eef3ff 26%, #f8fbff 100%)",
    padding: isMobileAdmin ? 12 : 20,
    boxSizing: "border-box",
  };

  const cardStyle = {
    background: "rgba(255,255,255,0.88)",
    border: "1px solid rgba(148,163,184,0.18)",
    borderRadius: isMobileAdmin ? 18 : 24,
    boxShadow: "0 20px 60px rgba(15,23,42,0.08)",
    backdropFilter: "blur(14px)",
  };

  const subtleCardStyle = {
    ...cardStyle,
    boxShadow: "0 10px 28px rgba(15,23,42,0.06)",
  };

  const primaryButton = {
    width: "100%",
    padding: isMobileAdmin ? "14px 14px" : "15px 16px",
    borderRadius: 14,
    border: "none",
    background: uploading
      ? "linear-gradient(135deg, #94a3b8 0%, #64748b 100%)"
      : "linear-gradient(135deg, #1d4ed8 0%, #2563eb 50%, #3b82f6 100%)",
    color: "white",
    cursor: uploading ? "default" : "pointer",
    fontWeight: 800,
    letterSpacing: "0.01em",
    boxShadow: uploading ? "none" : "0 18px 30px rgba(37,99,235,0.22)",
  };

  const ghostButton = {
    padding: isMobileAdmin ? "11px 12px" : "10px 14px",
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.28)",
    background: "rgba(255,255,255,0.84)",
    cursor: "pointer",
    fontWeight: 700,
    color: "#0f172a",
    boxShadow: "0 6px 14px rgba(15,23,42,0.04)",
  };

  return (
    <div style={shellBg}>
      <div style={{ maxWidth: 1400, margin: "0 auto" }}>
        <div
          style={{
            ...cardStyle,
            padding: isMobileAdmin ? 16 : 24,
            marginBottom: 16,
            background:
              "radial-gradient(circle at top right, rgba(59,130,246,0.12), transparent 34%), linear-gradient(135deg, rgba(15,23,42,0.96) 0%, rgba(30,41,59,0.94) 58%, rgba(37,99,235,0.92) 100%)",
            color: "white",
            border: "1px solid rgba(255,255,255,0.08)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: isMobileAdmin ? "stretch" : "flex-start",
              gap: 14,
              flexDirection: isMobileAdmin ? "column" : "row",
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  borderRadius: 999,
                  padding: "6px 12px",
                  background: "rgba(255,255,255,0.08)",
                  fontSize: 12,
                  fontWeight: 700,
                  marginBottom: 12,
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: 999, background: "#22c55e" }} />
                ADMIN CONSOLE
              </div>
              <div style={{ fontSize: isMobileAdmin ? 26 : 32, fontWeight: 900, letterSpacing: "-0.03em" }}>
                관리자 페이지
              </div>
              {readOnly && <div style={{marginTop:12,display:"grid",gap:8}}>
                <p>{passwordResetPreview?"신규 인증 관리자 테스트 · ID 변경 및 업로드 제한":"신규 인증 관리자 테스트 · ID·비밀번호 변경 및 업로드 제한"}</p>
                <p role="status">{assignmentMessage}</p>
                {passwordResetPreview && <div style={{display:"grid",gap:6}}>
                  <label>재설정 작업 ID <input aria-label="재설정 작업 ID" value={resetLookup} onChange={e=>setResetLookup(e.target.value)} maxLength={36}/></label>
                  <button type="button" disabled={!assignmentReady||assignmentBusy} onClick={checkResetStatus}>재설정 상태 조회</button>
                  {resetOperation&&<p>최근 요청: {resetTarget} · {resetOperation}</p>}
                  {!editing&&<p role="status">{resetMessage}</p>}
                </div>}
                {!assignmentReady && <>
                  <button type="button" disabled={assignmentBusy} onClick={refreshAssignmentMfa}>파일 배정 인증 확인</button>
                  {mfaFactors.length>0 && <>
                    <select aria-label="관리자 인증 앱" value={mfaFactor} onChange={e=>setMfaFactor(e.target.value)}>{mfaFactors.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select>
                    <input aria-label="MFA 인증 코드" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={mfaCode} onChange={e=>setMfaCode(e.target.value.replace(/[^0-9]/g,""))}/>
                    <button type="button" disabled={assignmentBusy||mfaCode.length!==6||!mfaFactor} onClick={unlockAssignment}>파일 배정 MFA 인증</button>
                  </>}
                </>}
              </div>}
              <div
                style={{
                  marginTop: 10,
                  color: "rgba(255,255,255,0.8)",
                  lineHeight: 1.6,
                  fontSize: isMobileAdmin ? 13 : 14,
                  maxWidth: 680,
                }}
              >
                사용자 관리, 엑셀 업로드, 파일 배정을 한 화면에서 처리할 수 있도록 정리한 운영 콘솔입니다.
                모바일에서도 카드형 레이아웃으로 읽기 쉽도록 구성했습니다.
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gap: 10,
                alignSelf: isMobileAdmin ? "stretch" : "flex-start",
                minWidth: isMobileAdmin ? "100%" : 250,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  background: "rgba(255,255,255,0.08)",
                  border: "1px solid rgba(255,255,255,0.08)",
                  borderRadius: 16,
                  padding: "12px 14px",
                }}
              >
                <div>
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.64)", marginBottom: 4 }}>로그인 관리자</div>
                  <div style={{ fontWeight: 800, fontSize: 15 }}>{currentUser?.id || "-"}</div>
                </div>
                <div
                  style={{
                    padding: "6px 10px",
                    borderRadius: 999,
                    background: "rgba(34,197,94,0.18)",
                    color: "#bbf7d0",
                    fontSize: 12,
                    fontWeight: 800,
                  }}
                >
                  ONLINE
                </div>
              </div>

              <button onClick={onBack} style={{ ...ghostButton, width: "100%", background: "rgba(255,255,255,0.94)" }}>
                지도로 돌아가기
              </button>
            </div>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: isMobileAdmin ? "1fr" : "repeat(4, minmax(0, 1fr))",
            gap: 12,
            marginBottom: 16,
          }}
        >
          {[
            { label: "관리 대상 사용자", value: users.length, tone: "#0f172a", bg: "rgba(15,23,42,0.06)" },
            { label: "배정 가능 파일", value: readyFiles.length, tone: "#047857", bg: "rgba(16,185,129,0.10)" },
            { label: "처리 중 파일", value: fileStats.processing, tone: "#1d4ed8", bg: "rgba(59,130,246,0.10)" },
            { label: "실패 파일", value: fileStats.failed, tone: "#b91c1c", bg: "rgba(239,68,68,0.10)" },
          ].map((item) => (
            <div key={item.label} style={{ ...subtleCardStyle, padding: 16 }}>
              <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>{item.label}</div>
              <div style={{ fontSize: isMobileAdmin ? 24 : 30, fontWeight: 900, color: item.tone, letterSpacing: "-0.03em" }}>
                {item.value}
              </div>
              <div style={{ marginTop: 10, height: 8, borderRadius: 999, background: item.bg }} />
            </div>
          ))}
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: isTabletAdmin ? "1fr" : "390px minmax(0, 1fr)",
            gap: 16,
            alignItems: "start",
          }}
        >
          <div style={{ display: "grid", gap: 16 }}>
            <div style={{ ...cardStyle, padding: isMobileAdmin ? 16 : 20 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: 20, fontWeight: 900, color: "#0f172a" }}>엑셀 업로드</div>
                  <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                    원본 업로드 후 서버에서 도로명주소, 건물명, geoCache를 생성합니다.
                  </div>
                </div>
                <div
                  style={{
                    padding: "6px 10px",
                    borderRadius: 999,
                    background: uploading ? "rgba(59,130,246,0.12)" : "rgba(15,23,42,0.06)",
                    color: uploading ? "#1d4ed8" : "#334155",
                    fontSize: 12,
                    fontWeight: 800,
                    whiteSpace: "nowrap",
                  }}
                >
                  {uploading ? "처리 중" : "대기"}
                </div>
              </div>

              <label
                htmlFor="admin-upload-input"
                style={{
                  display: "grid",
                  gap: 8,
                  borderRadius: 18,
                  border: "1px dashed rgba(59,130,246,0.35)",
                  background: "linear-gradient(180deg, rgba(239,246,255,0.85) 0%, rgba(248,250,252,0.88) 100%)",
                  padding: isMobileAdmin ? 14 : 18,
                  marginBottom: 14,
                  cursor: "pointer",
                }}
              >
                <div style={{ fontWeight: 800, color: "#0f172a" }}>업로드할 .xlsx 파일 선택</div>
                <div style={{ fontSize: 12, color: "#64748b", lineHeight: 1.5, wordBreak: "break-all" }}>
                  {selectedFile ? `${selectedFile.name} 선택됨` : "모바일에서도 바로 선택할 수 있습니다."}
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: isMobileAdmin ? "100%" : 140,
                    padding: "10px 12px",
                    borderRadius: 12,
                    background: "rgba(37,99,235,0.1)",
                    color: "#1d4ed8",
                    fontWeight: 800,
                    fontSize: 13,
                  }}
                >
                  파일 선택
                </div>
                <input
                  id="admin-upload-input"
                  disabled={readOnly && (!uploadStagePreview || !assignmentReady || assignmentBusy)}
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  style={{ display: "none" }}
                />
              </label>

              <button onClick={handleUpload} disabled={readOnly || uploading} style={primaryButton}>
                {uploading ? "업로드 처리 중..." : "엑셀 업로드 시작"}
              </button>
              {uploadStagePreview && <div style={{display:"grid",gap:8,marginTop:10}}>
                <button type="button" onClick={handleStageUpload} disabled={!assignmentReady||assignmentBusy||!selectedFile} style={ghostButton}>엑셀 임시 업로드</button>
                <p role="status">{stageMessage}</p>
                <label>업로드 작업 ID <input aria-label="업로드 작업 ID" value={stageLookup} maxLength={36} disabled={assignmentBusy} onChange={e=>{setStageLookup(e.target.value);setStageProgress(null);setStageProgressMessage("");}}/></label>
                <button type="button" disabled={!assignmentReady||assignmentBusy||!stageLookup.trim()} onClick={checkStageProgress} style={ghostButton}>가공 진행률 조회</button>
                {assignmentReady&&stageProgress&&<div role="status">
                  <progress aria-label="주소 가공 진행률" max={Math.max(1,stageProgress.total)} value={stageProgress.total===0&&["batches_complete","prepared"].includes(stageProgress.status)?1:stageProgress.processed}/>
                  <p>주소 처리 {stageProgress.processed}/{stageProgress.total}건 · {{queued:"대기",processing:"가공 중",batches_complete:"주소 처리 완료 · 파일 준비 대기",prepared:"가공 파일 준비 완료 · 배정 전",needs_review:"관리자 확인 필요"}[stageProgress.status]}</p>
                </div>}
                <p role="status">{stageProgressMessage}</p>
                <small>격리 테스트: 이 화면은 원본 임시 저장 및 읽기 전용 진행률 조회만 수행합니다. 실제 가공과 작업자 배정은 실행되지 않습니다.</small>
              </div>}
            </div>

            <div style={{ ...cardStyle, padding: isMobileAdmin ? 16 : 20 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: isMobileAdmin ? "stretch" : "center",
                  gap: 10,
                  marginBottom: 14,
                  flexDirection: isMobileAdmin ? "column" : "row",
                }}
              >
                <div>
                  <div style={{ fontSize: 20, fontWeight: 900, color: "#0f172a" }}>파일 목록</div>
                  <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                    버킷 루트에 확인된 엑셀 파일과 메타 상태를 함께 표시합니다.
                  </div>
                </div>
                <button onClick={fetchFiles} style={{ ...ghostButton, width: isMobileAdmin ? "100%" : "auto" }}>
                  {loadingFiles ? "불러오는 중..." : "새로고침"}
                </button>
              </div>

              <div style={{ display: "grid", gap: 10, maxHeight: isMobileAdmin ? "none" : 460, overflowY: "auto", paddingRight: 2 }}>
                {loadingFiles ? (
                  <div style={{ padding: 16, color: "#64748b" }}>불러오는 중...</div>
                ) : dedupedFiles.length === 0 ? (
                  <div style={{ padding: 16, color: "#64748b" }}>업로드된 파일이 없습니다.</div>
                ) : (
                  dedupedFiles.map((f) => {
                    const statusMeta = getFileStatusMeta(f);
                    const percent = getFileProgressPercent(
                      f,
                      String(f?.status ?? "").trim().toLowerCase() === FILE_STATUS_READY || f?.source === "bucket" ? 100 : 0
                    );
                    return (
                      <div
                        key={f.id || f.file_name}
                        style={{
                          borderRadius: 18,
                          padding: 14,
                          border: `1px solid ${statusMeta.border}`,
                          background: "linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(248,250,252,0.96) 100%)",
                          boxShadow: "0 10px 24px rgba(15,23,42,0.05)",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 800, fontSize: 14, color: "#0f172a", wordBreak: "break-all" }}>
                              {f.file_name}
                            </div>
                            <div style={{ marginTop: 6, fontSize: 12, color: "#64748b", wordBreak: "break-all" }}>
                              원본명: {f.original_name || f.file_name}
                            </div>
                          </div>
                          <div
                            style={{
                              padding: "7px 10px",
                              borderRadius: 999,
                              background: statusMeta.chipBg,
                              color: statusMeta.chipColor,
                              fontSize: 12,
                              fontWeight: 800,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {statusMeta.label}
                          </div>
                        </div>

                        <div style={{ marginTop: 12, height: 10, borderRadius: 999, background: "rgba(148,163,184,0.16)", overflow: "hidden" }}>
                          <div
                            style={{
                              width: `${Math.max(0, Math.min(100, percent))}%`,
                              height: "100%",
                              borderRadius: 999,
                              background:
                                String(f?.status ?? "").trim().toLowerCase() === FILE_STATUS_FAILED
                                  ? "linear-gradient(135deg, #ef4444 0%, #dc2626 100%)"
                                  : "linear-gradient(135deg, #2563eb 0%, #60a5fa 100%)",
                            }}
                          />
                        </div>

                        <div style={{ marginTop: 10, fontSize: 12, color: "#334155", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                          진행률 <b>{percent}%</b> · {f.progress_message || "-"}
                        </div>
                        {f.error_message ? (
                          <div style={{ marginTop: 8, fontSize: 12, color: "#b91c1c", whiteSpace: "pre-wrap" }}>
                            오류: {f.error_message}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div style={{ ...cardStyle, padding: isMobileAdmin ? 16 : 20, overflow: "hidden" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: isMobileAdmin ? "stretch" : "center",
                gap: 12,
                flexDirection: isMobileAdmin ? "column" : "row",
                marginBottom: 14,
              }}
            >
              <div>
                <div style={{ fontSize: 20, fontWeight: 900, color: "#0f172a" }}>사용자 관리</div>
                <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                  아이디, 역할, 권역, 조, 현재파일과 파일배정을 모바일 카드/데스크탑 표로 제공합니다.
                </div>
              </div>

              <div style={{ display: "flex", gap: 8, width: isMobileAdmin ? "100%" : "auto", flexDirection: isMobileAdmin ? "column" : "row" }}>
                <input
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="아이디 / 역할 / 권역 / 조 / 파일 검색"
                  style={{
                    padding: "12px 14px",
                    borderRadius: 14,
                    border: "1px solid rgba(148,163,184,0.28)",
                    minWidth: isMobileAdmin ? "100%" : 280,
                    width: isMobileAdmin ? "100%" : 320,
                    background: "rgba(255,255,255,0.9)",
                    boxSizing: "border-box",
                    outline: "none",
                  }}
                />
                <button onClick={fetchUsers} style={{ ...ghostButton, width: isMobileAdmin ? "100%" : "auto" }}>
                  {loadingUsers ? "불러오는 중..." : "새로고침"}
                </button>
              </div>
            </div>

            {isMobileAdmin ? (
              <div style={{ display: "grid", gap: 12 }}>
                {loadingUsers ? (
                  <div style={{ padding: 16, color: "#64748b" }}>불러오는 중...</div>
                ) : filteredUsers.length === 0 ? (
                  <div style={{ padding: 16, color: "#64748b" }}>조회된 사용자가 없습니다.</div>
                ) : (
                  filteredUsers.map((row) => (
                    <div
                      key={row.id}
                      style={{
                        borderRadius: 18,
                        padding: 14,
                        border: "1px solid rgba(148,163,184,0.16)",
                        background: "linear-gradient(180deg, rgba(255,255,255,0.96) 0%, rgba(248,250,252,0.96) 100%)",
                        boxShadow: "0 10px 24px rgba(15,23,42,0.05)",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 10 }}>
                        <div>
                          <div style={{ fontWeight: 900, fontSize: 16, color: "#0f172a" }}>{row.id}</div>
                          <div style={{ marginTop: 4, fontSize: 12, color: "#64748b" }}>{row.worker_type || USER_ROLE.MODEM}</div>
                        </div>
                        <button disabled={readOnly && (!assignmentReady || assignmentBusy)} onClick={() => openEdit(row)} style={{ ...ghostButton, padding: "9px 12px" }}>
                          상세 편집
                        </button>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10, marginBottom: 12 }}>
                        <div style={{ padding: 12, borderRadius: 14, background: "rgba(15,23,42,0.04)" }}>
                          <div style={{ fontSize: 11, color: "#64748b", marginBottom: 4 }}>권역</div>
                          <div style={{ fontWeight: 800, color: "#0f172a" }}>{row.category ?? "-"}</div>
                        </div>
                        <div style={{ padding: 12, borderRadius: 14, background: "rgba(15,23,42,0.04)" }}>
                          <div style={{ fontSize: 11, color: "#64748b", marginBottom: 4 }}>조</div>
                          <div style={{ fontWeight: 800, color: "#0f172a" }}>{row.Group ?? row.group ?? "-"}</div>
                        </div>
                      </div>

                      <div style={{ fontSize: 11, color: "#64748b", marginBottom: 4 }}>현재파일</div>
                      <div
                        style={{
                          padding: "12px 12px",
                          borderRadius: 14,
                          border: "1px solid rgba(148,163,184,0.18)",
                          background: "rgba(255,255,255,0.86)",
                          fontWeight: 700,
                          color: "#0f172a",
                          wordBreak: "break-all",
                          marginBottom: 12,
                        }}
                      >
                        {row.data_file || "EMPTY"}
                      </div>

                      <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6 }}>파일배정</div>
                      <select
                        disabled={readOnly && (!assignmentReady || assignmentBusy || loadingUsers)}
                        aria-label={readOnly ? `파일 배정 ${row.id}` : undefined}
                        value={row.data_file || "EMPTY"}
                        onChange={(e) => assignFileQuickly(row.id, e.target.value)}
                        style={{
                          width: "100%",
                          padding: "12px 12px",
                          borderRadius: 14,
                          border: "1px solid rgba(148,163,184,0.24)",
                          background: "white",
                        }}
                      >
                        <option value="EMPTY">EMPTY</option>
                        {readyFiles.map((f) => (
                          <option key={f.file_name} value={f.file_name}>
                            {f.file_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div style={{ overflowX: "auto", border: "1px solid rgba(148,163,184,0.16)", borderRadius: 18 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 900 }}>
                  <thead>
                    <tr style={{ background: "linear-gradient(180deg, rgba(248,250,252,1) 0%, rgba(241,245,249,1) 100%)" }}>
                      {["아이디", "역할", "권역", "조", "현재파일", "파일배정"].map((h) => (
                        <th
                          key={h}
                          style={{
                            textAlign: "left",
                            padding: "14px 12px",
                            borderBottom: "1px solid rgba(148,163,184,0.18)",
                            fontSize: 13,
                            color: "#334155",
                          }}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {loadingUsers ? (
                      <tr>
                        <td colSpan={6} style={{ padding: 18, color: "#64748b" }}>
                          불러오는 중...
                        </td>
                      </tr>
                    ) : filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ padding: 18, color: "#64748b" }}>
                          조회된 사용자가 없습니다.
                        </td>
                      </tr>
                    ) : (
                      filteredUsers.map((row) => (
                        <tr
                          key={row.id}
                          onClick={() => openEdit(row)}
                          style={{
                            cursor: "pointer",
                            transition: "background 0.2s ease",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(37,99,235,0.035)")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                        >
                          <td style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)", fontWeight: 700 }}>{row.id}</td>
                          <td style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)" }}>{row.worker_type || USER_ROLE.MODEM}</td>
                          <td style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)" }}>{row.category ?? "-"}</td>
                          <td style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)" }}>{row.Group ?? row.group ?? "-"}</td>
                          <td style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)", wordBreak: "break-all" }}>
                            {row.data_file || "EMPTY"}
                          </td>
                          <td
                            style={{ padding: "14px 12px", borderBottom: "1px solid rgba(241,245,249,1)" }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <select
                              disabled={readOnly && (!assignmentReady || assignmentBusy || loadingUsers)}
                        aria-label={readOnly ? `파일 배정 ${row.id}` : undefined}
                        value={row.data_file || "EMPTY"}
                              onChange={(e) => assignFileQuickly(row.id, e.target.value)}
                              style={{
                                width: 240,
                                maxWidth: "100%",
                                padding: "10px 12px",
                                borderRadius: 12,
                                border: "1px solid rgba(148,163,184,0.24)",
                                background: "white",
                              }}
                            >
                              <option value="EMPTY">EMPTY</option>
                              {readyFiles.map((f) => (
                                <option key={f.file_name} value={f.file_name}>
                                  {f.file_name}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ fontSize: 12, color: "#64748b", marginTop: 10 }}>
              {isMobileAdmin
                ? "모바일에서는 카드 형식으로 배정과 상세 편집을 쉽게 할 수 있습니다."
                : "사용자 행을 클릭하면 상세 편집창이 열립니다."}
            </div>
          </div>
        </div>
      </div>

      {editing && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15,23,42,0.42)",
            backdropFilter: "blur(6px)",
            zIndex: 1000001,
            display: "flex",
            alignItems: isMobileAdmin ? "flex-end" : "center",
            justifyContent: "center",
            padding: isMobileAdmin ? 0 : 18,
          }}
          onClick={() => setEditing(null)}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 560,
              background: "linear-gradient(180deg, rgba(255,255,255,0.98) 0%, rgba(248,250,252,0.98) 100%)",
              borderRadius: isMobileAdmin ? "22px 22px 0 0" : 24,
              padding: isMobileAdmin ? 18 : 20,
              boxShadow: "0 30px 80px rgba(15,23,42,0.18)",
              maxHeight: isMobileAdmin ? "88vh" : "90vh",
              overflowY: "auto",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: 22, fontWeight: 900, color: "#0f172a" }}>사용자 편집</div>
                <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                  {readOnly ? "역할, 조회권한, 권역, 조를 수정할 수 있습니다. 파일 배정은 목록에서 변경하세요." : "역할, 권역, 조, 파일배정 정보를 수정할 수 있습니다."}
                </div>
              </div>
              <button onClick={() => setEditing(null)} style={{ ...ghostButton, padding: "8px 10px" }}>닫기</button>
            </div>

            <div style={{ display: "grid", gap: 12 }}>
              <label style={{ display: "grid", gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>아이디</span>
                <input
                  disabled={readOnly}
                  value={editing.id}
                  onChange={(e) => setEditing((prev) => ({ ...prev, id: e.target.value }))}
                  style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                />
              </label>

              {passwordResetPreview && <div style={{display:"grid",gap:8,border:"1px solid #cbd5e1",borderRadius:12,padding:10}}>
                <strong>비밀번호 재설정 (격리 테스트)</strong>
                <label>새 비밀번호<input aria-label="새 비밀번호" ref={resetPasswordRef} type="password" autoComplete="new-password" maxLength={128}/></label>
                <label>새 비밀번호 확인<input aria-label="새 비밀번호 확인" ref={resetConfirmationRef} type="password" autoComplete="new-password" maxLength={128}/></label>
                <button type="button" disabled={!assignmentReady||assignmentBusy||resetUncertain} onClick={()=>submitPasswordReset(editing.originalId)}>비밀번호 재설정</button>
                <p role="status">{resetMessage}</p>
              </div>}
              {!readOnly && <label style={{ display: "grid", gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>비밀번호</span>
                <input
                  value={editing.password}
                  onChange={(e) => setEditing((prev) => ({ ...prev, password: e.target.value }))}
                  style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                />
              </label>}

              <div style={{ display: "grid", gridTemplateColumns: isMobileAdmin ? "1fr" : "1fr 1fr", gap: 12 }}>
                <label style={{ display: "grid", gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>역할</span>
                  <select
                    aria-label="역할"
                    value={editing.worker_type}
                    onChange={(e) => setEditing((prev) => ({ ...prev, worker_type: e.target.value }))}
                    style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                  >
                    <option value={USER_ROLE.MODEM}>{USER_ROLE.MODEM}</option>
                    <option value={USER_ROLE.METER}>{USER_ROLE.METER}</option>
                    <option value="개통">개통</option>
                  </select>
                </label>

                <label style={{ display: "grid", gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>조회권한</span>
                  <select
                    aria-label="조회권한"
                    value={editing.can_view_others ? "true" : "false"}
                    onChange={(e) =>
                      setEditing((prev) => ({
                        ...prev,
                        can_view_others: e.target.value === "true",
                      }))
                    }
                    style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                  >
                    <option value="false">FALSE</option>
                    <option value="true">TRUE</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: isMobileAdmin ? "1fr" : "1fr 1fr", gap: 12 }}>
                <label style={{ display: "grid", gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>권역</span>
                  <input
                    aria-label="권역"
                    value={editing.category}
                    onChange={(e) => setEditing((prev) => ({ ...prev, category: e.target.value }))}
                    style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                  />
                </label>

                <label style={{ display: "grid", gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>조</span>
                  <input
                    aria-label="조"
                    value={editing.Group}
                    onChange={(e) => setEditing((prev) => ({ ...prev, Group: e.target.value }))}
                    style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                  />
                </label>
              </div>

              <label style={{ display: "grid", gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>파일 배정</span>
                <select
                  disabled={readOnly}
                  value={editing.data_file || "EMPTY"}
                  onChange={(e) => setEditing((prev) => ({ ...prev, data_file: e.target.value }))}
                  style={{ padding: "12px 13px", borderRadius: 12, border: "1px solid rgba(148,163,184,0.28)", background: "white" }}
                >
                  <option value="EMPTY">EMPTY</option>
                  {readyFiles.map((f) => (
                    <option key={f.file_name} value={f.file_name}>
                      {f.file_name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18, flexDirection: isMobileAdmin ? "column-reverse" : "row" }}>
              <button onClick={() => setEditing(null)} style={{ ...ghostButton, width: isMobileAdmin ? "100%" : "auto" }}>
                취소
              </button>
              <button
                onClick={saveUser}
                disabled={savingUserId === editing.originalId || (readOnly && (!assignmentReady || assignmentBusy))}
                style={{
                  ...primaryButton,
                  width: isMobileAdmin ? "100%" : 140,
                  background:
                    savingUserId === editing.originalId
                      ? "linear-gradient(135deg, #94a3b8 0%, #64748b 100%)"
                      : "linear-gradient(135deg, #0f172a 0%, #2563eb 100%)",
                  boxShadow: savingUserId === editing.originalId ? "none" : "0 16px 28px rgba(37,99,235,0.18)",
                }}
              >
                {savingUserId === editing.originalId ? "저장 중..." : "저장"}
              </button>
            </div>
          </div>
        </div>
      )}

      {uploadProgress.open && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15,23,42,0.42)",
            backdropFilter: "blur(6px)",
            zIndex: 1000002,
            display: "flex",
            alignItems: isMobileAdmin ? "flex-end" : "center",
            justifyContent: "center",
            padding: isMobileAdmin ? 0 : 18,
          }}
          onClick={closeUploadProgress}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 480,
              background: "linear-gradient(180deg, rgba(255,255,255,0.98) 0%, rgba(248,250,252,0.98) 100%)",
              borderRadius: isMobileAdmin ? "22px 22px 0 0" : 24,
              padding: isMobileAdmin ? 18 : 20,
              boxShadow: "0 30px 80px rgba(15,23,42,0.18)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 22, fontWeight: 900, marginBottom: 8, color: "#0f172a" }}>업로드 진행상황</div>
            <div style={{ fontSize: 13, color: "#64748b", wordBreak: "break-all", marginBottom: 14 }}>
              파일: {uploadProgress.fileName || "-"}
            </div>
            <div style={{ height: 14, borderRadius: 999, background: "rgba(148,163,184,0.18)", overflow: "hidden", marginBottom: 10 }}>
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, uploadProgress.percent || 0))}%`,
                  height: "100%",
                  background:
                    uploadProgress.status === FILE_STATUS_FAILED
                      ? "linear-gradient(135deg, #ef4444 0%, #dc2626 100%)"
                      : "linear-gradient(135deg, #2563eb 0%, #60a5fa 100%)",
                  transition: "width 0.35s ease",
                }}
              />
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, marginBottom: 8, color: "#0f172a" }}>
              {Math.max(0, Math.min(100, uploadProgress.percent || 0))}%
            </div>
            <div style={{ fontSize: 13, color: "#334155", whiteSpace: "pre-wrap", lineHeight: 1.7 }}>
              {uploadProgress.message || "처리 중..."}
            </div>
            {uploadProgress.error ? (
              <div style={{ fontSize: 12, color: "#b91c1c", marginTop: 10, whiteSpace: "pre-wrap", lineHeight: 1.6 }}>
                오류: {uploadProgress.error}
              </div>
            ) : null}
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 12 }}>
              % 값은 원본 업로드 + 서버 가공 전체 단계를 기준으로 표시됩니다.
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
              <button
                onClick={closeUploadProgress}
                disabled={uploading}
                style={{
                  ...ghostButton,
                  width: isMobileAdmin ? "100%" : 120,
                  opacity: uploading ? 0.55 : 1,
                  cursor: uploading ? "default" : "pointer",
                }}
              >
                확인
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function App() {
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [loggedIn, setLoggedIn] = useState(false);
  const [previewUser, setPreviewUser] = useState(null);
  const previewBusyRef = useRef(false);
  const [previewBusy, setPreviewBusy] = useState(AUTH_MAP_PREVIEW);
  const [loginGate,setLoginGate] = useState(null);
  const setPreviewTransition = (busy) => { previewBusyRef.current = busy; setPreviewBusy(busy); };
  const secureMapActiveRef = useRef(false);
  const secureAuthIdRef = useRef(null);
  const secureRestoreAttemptedRef = useRef(false);
  useEffect(() => {
    if (!AUTH_PREVIEW) return;
    try {
      return subscribePreviewSession((event, session) => {
        if (event === "SIGNED_OUT" || !session) setPreviewUser(null);
        if (AUTH_MAP_PREVIEW && secureMapActiveRef.current && (event === "SIGNED_OUT" || (session && secureAuthIdRef.current && session.id !== secureAuthIdRef.current))) {
          secureMapActiveRef.current = false;
          invalidateExcelCache();
          window.location.reload();
        }
      });
    } catch { setPreviewUser(null); }
  }, []);
  const [screen, setScreen] = useState("map");
  const [data, setData] = useState([]);
  const [map, setMap] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [counts, setCounts] = useState({ 완료: 0, 불가: 0, 미방문: 0 });
  const [mapType, setMapType] = useState("ROADMAP");
  const otherUserOverlays = useRef([]);
  const [geoCache, setGeoCache] = useState({});
  // 🔹 주소 라벨 오버레이들 저장
  const addressOverlaysRef = useRef([]);
  // 🔹 이 레벨 이하에서만 주소 라벨을 보여준다 (값은 취향대로 조절)
  const LABEL_SHOW_LEVEL = 5;

  // 🔴 내 위치 오버레이 & watchId
  const myLocationOverlayRef = useRef(null);
  const myLocationWatchIdRef = useRef(null);

  // ✅ 마커 개수 필터 (입력 숫자 이상만 표시, 비어 있으면 전체)
  const [minMarkerCount, setMinMarkerCount] = useState("");

  // ✅ 상태 필터(다중 체크): [] 이면 "전체"로 취급
  const [statusFilters, setStatusFilters] = useState([...STATUS_OPTIONS]);

  // ✅ 계기타입 필터(다중 체크): [] 이면 "전체"로 취급
  const [meterTypeFilters, setMeterTypeFilters] = useState([]);

  // ✅ 통신방식 필터(다중 체크): [] 이면 "전체"로 취급
  const [commTypeFilters, setCommTypeFilters] = useState([]);

  // ✅ 통신방식 필터 표시값 정규화
  const getCommTypeFilterValue = (row) => {
    const s = String(row?.comm_type ?? "").trim();
    return s || "미입력";
  };

  // ✅ 현재 데이터에 존재하는 계기타입 목록(필터 UI용)
  const availableMeterTypes = React.useMemo(() => {
    const s = new Set();
    for (const r of data || []) {
      const t = getMeterType(r?.meter_id);
      if (t) s.add(t);
    }
    return Array.from(s).sort();
  }, [data]);

  // ✅ 현재 데이터에 존재하는 통신방식 목록(필터 UI용)
  const availableCommTypes = React.useMemo(() => {
    const s = new Set();
    for (const r of data || []) {
      s.add(getCommTypeFilterValue(r));
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b, "ko-KR", { numeric: true }));
  }, [data]);

  // ✅ "표시/숨김이 바뀔 수 있는 필터"가 켜져 있나?
  const isStatusFilterActive =
    statusFilters.length > 0 && statusFilters.length < STATUS_OPTIONS.length;
  const isMeterTypeFilterActive = meterTypeFilters.length > 0;
  const isCommTypeFilterActive = commTypeFilters.length > 0;


  // ✅ 주소 라벨 ON/OFF
  const [showAddressLabels, setShowAddressLabels] = useState(true);

  // ✅ 도로명 표시 토글 (화면 표시만)
const [useRoadAddress, setUseRoadAddress] = useState(false);

// ✅ 화면에 표시할 주소 결정 (도로명 우선 옵션)
const pickAddress = (row) => {
  const jibun = String(row?.address ?? "").trim();
  const road = String(row?.road_address ?? "").trim();
  return useRoadAddress && road ? road : jibun;
};

// ✅ 주소 라벨 내용은 주소 + 건물명만 구성
//    인입주전산화/인입주는 마커 위 라벨에는 표시하지 않고, 마커 클릭 팝업 안에서만 표시
const setAddressLabelContent = (labelEl, row, buildingName = "") => {
  if (!labelEl) return;

  const addressText = pickAddress(row);
  const bname = String(buildingName || row?.building_name || "").trim();

  labelEl.innerHTML = "";

  const addrDiv = document.createElement("div");
  addrDiv.textContent =
    bname && bname !== "__NONE__"
      ? `${addressText} (${bname})`
      : addressText;
  addrDiv.style.cssText = "font-weight:800;";
  labelEl.appendChild(addrDiv);
};


  // ✅ 미좌표(좌표 없는) 목록 모달
const [noCoordModalOpen, setNoCoordModalOpen] = useState(false);

// ✅ 좌표 없는 항목만 따로 모으기(중복 meter_id 제거)
const noCoordRows = React.useMemo(() => {
  const latest = new Map(); // meter_id -> row

  for (const r of data || []) {
    const mid = normalizeMeterId(r?.meter_id);
    if (!mid) continue;

    const latN = parseFloat(r?.lat);
    const lngN = parseFloat(r?.lng);

    // 좌표가 정상(finite)이면 제외
    if (Number.isFinite(latN) && Number.isFinite(lngN)) continue;


    // meter_id 중복 제거 (첫 1개만 유지)
    if (!latest.has(mid)) latest.set(mid, r);
  }

  const out = Array.from(latest.values());

  // 정렬: 리스트번호 -> 계기번호 -> 주소
  out.sort((a, b) => {
    const aList = String(a?.list_no ?? "");
    const bList = String(b?.list_no ?? "");
    const aNum = parseInt(aList, 10);
    const bNum = parseInt(bList, 10);

    if (!Number.isNaN(aNum) && !Number.isNaN(bNum) && aNum !== bNum) return aNum - bNum;
    if (aList !== bList) return aList.localeCompare(bList, "ko-KR", { numeric: true });

    const aMid = normalizeMeterId(a?.meter_id);
    const bMid = normalizeMeterId(b?.meter_id);
    if (aMid !== bMid) return aMid.localeCompare(bMid, "ko-KR", { numeric: true });

    return String(a?.address ?? "").localeCompare(String(b?.address ?? ""), "ko-KR");
  });

  return out;
}, [data]);


  // ✅ 검색창 (리스트번호/계기번호/주소)
  const [searchText, setSearchText] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);

  // ✅ 검색/필터 패널 열기 토글(UI만)
  const [searchPanelOpen, setSearchPanelOpen] = useState(false);
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);

  // ✅ 모바일 여부(터치 영역/패널 스케일 조절)
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 520);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 520);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // ✅ 임의 마커 수정/삭제용 오버레이
  const customEditOverlayRef = useRef(null);
  const editingCustomIdRef = useRef(null);
  const customEditDraftRef = useRef(null);


  // ✅ 사용자 역할 / 관리자 여부
  const currentUserRole = React.useMemo(
    () => resolveUserRole(currentUser),
    [currentUser]
  );

  const isAdmin = currentUserRole === USER_ROLE.ADMIN;
  const isMeterWorker = currentUserRole === USER_ROLE.METER;

  // 🔴 내 위치(방향 화살표) 엘리먼트 ref
  const myLocationArrowElRef = useRef(null);

  // 🔴 내 위치 이전값 저장(방향 계산용)
  const myLastPosRef = useRef(null);
  const myLastHeadingRef = useRef(null);

  // ✅ 방위각 계산(0=북쪽, 90=동쪽)
  const calcBearing = (lat1, lon1, lat2, lon2) => {
    const toRad = (d) => (d * Math.PI) / 180;
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x =
      Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.cos(toRad(lon2 - lon1));
    const brng = Math.atan2(y, x);
    return ((brng * 180) / Math.PI + 360) % 360;
  };


  debugLog("[DEBUG][SUPABASE_URL]", SUPABASE_URL);

    // ➕ 임의 마커 추가 모드
  const [isAddMarkerMode, setIsAddMarkerMode] = useState(false);

  // 임의 마커 데이터(로컬 저장)
  const [customMarkers, setCustomMarkers] = useState([]);

    // ✅ 임의 마커 DB 동기화(실시간 X)
  const customMarkersFetchSeqRef = useRef(0);
  const lastCustomFetchAtRef = useRef(0);

  const fetchCustomMarkersFromDB = async (force = false) => {
    const dataFile = currentUser?.data_file;
    if (!dataFile) return;

    // 너무 자주 호출 방지(기존 최신화 흐름에 얹기)
    const now = Date.now();
    if (!force && now - lastCustomFetchAtRef.current < 1500) return;
    lastCustomFetchAtRef.current = now;

    const seq = ++customMarkersFetchSeqRef.current;

    const { data: rows, error } = await supabase
      .from("custom_markers")
      .select("id,lat,lng,text,updated_at")
      .eq("data_file", dataFile)
      .order("updated_at", { ascending: true })
      .limit(5000);

    if (error) {
      debugError("[ERROR][CUSTOM] fetch:", error.message);
      return;
    }
    if (seq !== customMarkersFetchSeqRef.current || (AUTH_MAP_PREVIEW && !secureMapActiveRef.current)) return;

    setCustomMarkers(
      (rows || [])
        .map((r) => ({
          id: r.id,
          lat: Number(r.lat),
          lng: Number(r.lng),
          text: String(r.text ?? "").trim(),
        }))
        .filter(
          (m) =>
            m.id &&
            Number.isFinite(m.lat) &&
            Number.isFinite(m.lng)
        )
    );
  };

  // Legacy map remains isolated from the authenticated preview until read policies are integrated.
  const mapWorkRouting = createWorkUiRouting({enabled:AUTH_MAP_PREVIEW,client:AUTH_MAP_PREVIEW?getWorkPreviewClient():undefined,legacy:{
    async saveStatus(file,rows) {
      const {data,error}=await supabase.from("meters").upsert(rows,{onConflict:"data_file,meter_id,address"}).select("meter_id");
      if(error)throw error;
      return data;
    },
    async writeMarker(file,marker) {
      const {error}=await supabase.from("custom_markers").upsert(marker).select("id");
      if(error)throw error;
    },
    async adminLocations() {
  // 1) users 테이블에서 worker_type 이 입력된 일반사용자만 추림
  const { data: userRows, error: userError } = await supabase
    .from("users")
    .select("id,data_file,worker_type");

  if (userError) {
    debugError("[ERROR][OTHERS] users:", userError.message);
    return null;
  }

  const workerTypeByUser = new Map();
  const allowedUserIds = new Set(
    (userRows || [])
      .filter((u) => {
        const workerType = String(u?.worker_type ?? "").trim();
        if (!workerType || workerType.toUpperCase() === "NULL") return false;
        return workerType !== USER_ROLE.ADMIN;
      })
      .map((u) => {
        const uid = String(u.id);
        workerTypeByUser.set(uid, String(u?.worker_type ?? "").trim());
        return uid;
      })
  );

  debugLog("[DEBUG][OTHERS] worker_type users:", allowedUserIds.size);

  // 2) 마지막 위치 조회
  const { data: rows, error } = await supabase
    .from("user_last_locations")
    .select("user_id,data_file,address,lat,lng,status,updated_at")
    .not("user_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(5000);

  if (error) {
    debugError("[ERROR][OTHERS] user_last_locations:", error.message);
    return null;
  }


      return {rows,allowedUserIds,workerTypeByUser};
    },
    async deleteMarker(file,id) {
      const {error}=await supabase.from("custom_markers").delete().eq("data_file",file).eq("id",id);
      if(error)throw error;
    }
  }});

  const upsertCustomMarkerToDB = async (m) => {
    const dataFile = currentUser?.data_file;
    if (!dataFile || !m?.id) return;

    const payload = {
      id: m.id,
      data_file: dataFile,
      lat: Number(m.lat),
      lng: Number(m.lng),
      text: m.text || "",
      created_by: currentUser?.id || null,
      updated_at: new Date().toISOString(),
    };

    if (AUTH_MAP_PREVIEW) await getVerifiedAssignedDataFile();
    await mapWorkRouting.writeMarker(dataFile, payload);
  };

  const deleteCustomMarkerFromDB = async (id) => {
    const dataFile = currentUser?.data_file;
    if (!dataFile || !id) return;

    if (AUTH_MAP_PREVIEW) await getVerifiedAssignedDataFile();
    await mapWorkRouting.deleteMarker(dataFile, id);
  };


  // 지도 위에 올려진 임의 마커 객체들 보관(삭제/재렌더용)
  const customMarkerObjsRef = useRef([]);

  // 드래그 중인 임시 마커(추가 모드에서 1개만)
  const draftMarkerRef = useRef(null);

  // 텍스트 입력 오버레이
  const customInputOverlayRef = useRef(null);

  // ✅ "마커 없는 곳" 주소검색 결과 표시용 임시 마커/라벨
const searchTempRef = useRef({ marker: null, label: null });

const clearSearchTemp = () => {
  try { searchTempRef.current.marker?.setMap(null); } catch {}
  try { searchTempRef.current.label?.setMap(null); } catch {}
  searchTempRef.current = { marker: null, label: null };
};

  const showSearchTemp = (lat, lng, labelText = "") => {
  if (!map || !window.kakao?.maps) return;

  clearSearchTemp();

  const pos = new window.kakao.maps.LatLng(lat, lng);

  const marker = new window.kakao.maps.Marker({ position: pos });
  marker.setMap(map);

  const openAddFromSearch = () => {
    try { searchTempRef.current.label?.setMap(null); } catch {} // ✅ 라벨 잠시 숨김
    // ✅ 임시마커 클릭 → “➕추가”랑 동일한 메모 모달 열기
    openCustomTextEditor(
  pos,
  (text) => {
    const id = genUUID();
    const markerObj = { id, lat: Number(lat), lng: Number(lng), text };

    if (!AUTH_MAP_PREVIEW) setCustomMarkers((prev) => [...prev, markerObj]);

    (async () => {
      try {
        await upsertCustomMarkerToDB(markerObj);
        if (AUTH_MAP_PREVIEW && secureMapActiveRef.current) setCustomMarkers((prev) => [...prev, markerObj]);
        await fetchCustomMarkersFromDB(true);
      } catch (e) {
        debugError("[ERROR][CUSTOM][FROM_SEARCH] insert:", e.message);
        if (AUTH_MAP_PREVIEW) alert("임의 마커 저장 실패");
      } finally {
        clearSearchTemp();
      }
    })();
  },
  labelText || "",
  () => clearSearchTemp() // ✅ 삭제 누르면 검색 임시핀/라벨 제거
);

  };

  // ✅ 임시 “마커” 클릭해도 추가 모달 뜨게
  window.kakao.maps.event.addListener(marker, "click", () => {
    openAddFromSearch();
  });

  const labelEl = document.createElement("div");
  labelEl.style.cssText = `
    background: rgba(255,255,255,0.95);
    border: 1px solid #ddd;
    border-radius: 10px;
    padding: 6px 8px;
    font-size: 12px;
    font-weight: 800;
    box-shadow: 0 2px 10px rgba(0,0,0,0.18);
    white-space: nowrap;
    transform: translateY(-8px);
    cursor: pointer;
  `;
  labelEl.textContent = labelText || "검색 위치";

  // ✅ 라벨 클릭도 동일하게 “추가 모달”
  labelEl.addEventListener("click", (e) => {
    e.stopPropagation();
    openAddFromSearch();
  });

  const label = new window.kakao.maps.CustomOverlay({
    position: pos,
    content: labelEl,
    yAnchor: 2.3,
    zIndex: 999999,
  });
  label.setMap(map);

  searchTempRef.current = { marker, label };
};



  // 예: 데이터 파일이 "djdemo.xlsx" 라면 geoCache 파일명은 "geoCache_djdemo.xlsx.json"
  const GEO_CACHE_FILE = hasUsableDataFile(currentUser?.data_file)
    ? `geoCache_${currentUser?.data_file}.json`
    : null;

  // 🔹 마커 오버레이들을 유지하기 위한 ref
  const markersRef = useRef([]);

  // ✅ (추가) "좌표/그룹"이 바뀌는 순간만 +1 (status 변경은 제외)
  const [layoutVersion, setLayoutVersion] = useState(0);

    // ✅ (추가) 좌표Key -> overlay, meter_id -> 좌표Key
  const overlayByKeyRef = useRef(new Map());
  const meterToKeyRef = useRef(new Map());

  // ✅ (추가) 좌표Key -> 건물명 캐시 / 라벨 DOM 저장(건물명 조회 후 라벨 갱신용)
  const buildingNameCacheRef = useRef(new Map()); // key("lat,lng") -> "건물명"
  const labelByKeyRef = useRef(new Map());        // key -> { el, overlay }

  // ✅ (추가) 전체 렌더를 디바운스로 요청하기 위한 장치
  const renderMarkersRefFn = useRef(null);

  const requestFullRender = useRef(
    debounce(() => {
      renderMarkersRefFn.current?.();
    }, 250)
  );


  // ✅ 최신 data를 이벤트 핸들러에서 안전하게 쓰기 위한 ref
const dataRef = useRef([]);
useEffect(() => {
  dataRef.current = data;
}, [data]);

  // ✅ 디버그: data 안의 lat/lng가 null인데 Number()가 0으로 바뀌는지 확인 (1번만)
useEffect(() => {
  if (!data || data.length === 0) return;

  // 너무 많이 찍히지 않게 1번만 찍기
  if (window.__printed_latlng_debug) return;
  window.__printed_latlng_debug = true;

  debugLog("========== [LAT/LNG DEBUG START] ==========");
  debugLog(
    data.slice(0, 20).map((r) => ({
      meter_id: r?.meter_id,
      lat_raw: r?.lat,
      lng_raw: r?.lng,
      lat_number: Number(r?.lat),
      lng_number: Number(r?.lng),
      lat_isFinite: Number.isFinite(Number(r?.lat)),
      lng_isFinite: Number.isFinite(Number(r?.lng)),
    }))
  );
  debugLog("TOTAL rows:", data.length);
  debugLog("========== [LAT/LNG DEBUG END] ==========");
}, [data]);


// ✅ status 변경으로 data가 바뀌어도 카운트는 항상 최신 유지 ✅✅✅
useEffect(() => {
  const next = { 완료: 0, 불가: 0, 미방문: 0 };

  for (const r of data || []) {
    const visibleStatus = getVisibleStatusByRole(r?.status, currentUserRole);
    next[visibleStatus] = (next[visibleStatus] || 0) + 1;
  }

  setCounts((prev) => {
    const same =
      prev.완료 === next.완료 &&
      prev.불가 === next.불가 &&
      prev.미방문 === next.미방문;
    return same ? prev : next;
  });
}, [data, currentUserRole]);

// ✅ meters 최신 상태 캐시 (meter_id -> row)
const metersCacheRef = useRef(new Map());

// ✅ fetch 중복/경합 방지용 시퀀스
const metersFetchSeqRef = useRef(0);

// 마커 조회/상태 저장 시 users 테이블의 실제 파일 배정을 확인합니다.
// 파일 배정이 로그인 이후 변경됐다면 오래된 엑셀의 데이터를 잘못 갱신하지 않습니다.
const getVerifiedAssignedDataFile = async () => {
  if (AUTH_MAP_PREVIEW) {
    if (!currentUser || !secureMapActiveRef.current) throw Error("로그인한 사용자 정보가 없습니다.");
    try {
      const p = await verifiedWorkerMapProfile(getWorkPreviewClient(), currentUser);
      if (!secureMapActiveRef.current) throw Error("Session closed");
      return p.data_file;
    } catch (error) {
      if (secureMapActiveRef.current) handleLogout();
      throw error;
    }
  }
  const userId = String(currentUser?.id ?? "").trim();
  if (!userId) throw new Error("로그인한 사용자 정보가 없습니다.");

  const { data: assignedUser, error } = await supabase
    .from("users")
    .select("data_file")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw error;

  const assignedFile = normalizeAssignedFileValue(assignedUser?.data_file);
  if (!hasUsableDataFile(assignedFile)) {
    throw new Error("계정에 할당된 엑셀 파일이 없습니다.");
  }
  if (assignedFile !== normalizeAssignedFileValue(currentUser?.data_file)) {
    throw new Error("할당된 엑셀 파일이 변경되었습니다. 다시 로그인해주세요.");
  }
  return assignedFile;
};


const METER_STATUS_PAGE_SIZE = 1000;
const METER_FILE_QUERY_THRESHOLD = 200;

// data_file 기준 상태를 id 키셋 페이지로 읽어 긴 meter_id IN URL을 피합니다.
const fetchMeterStatusRowsForFile = async (dataFile) => {
  const rows = [];
  let lastId = null;
  while (true) {
    let query = supabase
      .from("meters")
      .select("id,meter_id,status,updated_at")
      .eq("data_file", dataFile)
      .order("id", { ascending: true })
      .limit(METER_STATUS_PAGE_SIZE);
    if (lastId !== null) query = query.gt("id", lastId);

    const { data: page, error } = await query;
    if (error) throw error;
    if (!page || page.length === 0) break;

    rows.push(...page);
    const nextId = page[page.length - 1].id;
    if (nextId === lastId) throw new Error("계기 상태 페이지 조회가 진행되지 않았습니다.");
    lastId = nextId;
    if (page.length < METER_STATUS_PAGE_SIZE) break;
  }
  return rows;
};

// ✅ meters 상태를 "특정 meterIds"만 DB에서 읽어와서 data에 반영
const fetchMetersStatusByIds = async (meterIds) => {
  const ids = Array.from(new Set((meterIds || []).map(normalizeMeterId))).filter(Boolean);
  if (ids.length === 0) return;

  debugCount("[DEBUG][FETCH] meters by ids"); // ✅ 호출 위치/횟수 추적

  const dataFile = currentUser?.data_file;
  if (!dataFile) return; // ✅ 여기서 한번만 체크

  const seq = ++metersFetchSeqRef.current;
  const columns = "meter_id,status,updated_at";

  let rows = [];
  if (ids.length >= METER_FILE_QUERY_THRESHOLD) {
    try {
      const allowedIds = new Set(ids);
      rows = (await fetchMeterStatusRowsForFile(dataFile)).filter(
        (row) => allowedIds.has(normalizeMeterId(row.meter_id))
      );
    } catch (error) {
      debugError("[ERROR][FETCH] meters by file:", error.message);
      return;
    }
  } else {
    // 마커 클릭 등의 소량 계기 조회는 기존 방식 유지
    for (const part of chunkArray(ids, 500)) {
      const { data: chunkRows, error } = await supabase
        .from("meters")
        .select(columns)
        .eq("data_file", dataFile)
        .in("meter_id", part);
      if (error) {
        debugError("[ERROR][FETCH] meters:", error.message);
        return;
      }
      rows = rows.concat(chunkRows || []);
    }
  }

  // 더 최신 요청이 이미 시작됐으면 이번 결과는 버림
  if (seq !== metersFetchSeqRef.current) return;

  // meter_id별 가장 최신(updated_at)만 남기기
  const latest = new Map();
  for (const r of rows) {
    const id = normalizeMeterId(r.meter_id);
    const prev = latest.get(id);
    if (!prev || new Date(r.updated_at) > new Date(prev.updated_at)) latest.set(id, r);
  }

  // 조회 중 들어온 더 최신 Realtime 상태는 오래된 DB 응답으로 덮지 않습니다.
  for (const [id, row] of latest.entries()) {
    const cached = metersCacheRef.current.get(id);
    const cachedAt = Date.parse(cached?.updated_at);
    const fetchedAt = Date.parse(row?.updated_at);
    if (cached && Number.isFinite(cachedAt) && Number.isFinite(fetchedAt) && cachedAt > fetchedAt) {
      latest.set(id, cached);
    }
  }

  // 캐시 업데이트
  for (const [id, r] of latest.entries()) metersCacheRef.current.set(id, r);

  // data에 status만 반영
  setData((prev) =>
    prev.map((row) => {
      const id = normalizeMeterId(row.meter_id);
      const m = latest.get(id);
      return m ? { ...row, status: m.status || row.status } : row;
    })
  );

  // ✅ (추가) status만 바뀐 경우: 전체 renderMarkers 말고 해당 마커 색만 업데이트
  updateMarkerColorsByMeterIds(ids, latest);
};


  // activeOverlay 는 지금처럼 window 전역 써도 OK
  const getActiveOverlay = () => window.__activeOverlayRef || null;
  const setActiveOverlay = (ov) => (window.__activeOverlayRef = ov);


  const enterVerifiedWorkerMap = async () => {
    const client = getWorkPreviewClient();
    if (supabase !== client) throw Error("Authenticated shared client required");
    const profile = await verifiedActiveMapProfile(client);
    // Never carry a cached workbook across authenticated identities.
    invalidateExcelCache();
    secureAuthIdRef.current = profile.auth_user_id;
    secureMapActiveRef.current = true;
    if (profile.worker_type!=="관리자") await loadData(profile.data_file);
    else setData([]);
    await verifiedActiveMapProfile(client, profile);
    if (!secureMapActiveRef.current) throw Error("Session closed");
    setCurrentUser(profile);
    setLoggedIn(true);
  };

  // The optional local gate runs before any business profile or workbook read.
  const enterPreviewAfterGate = async () => {
    if (LOGIN_GATE_PREVIEW) {
      const client=getWorkPreviewClient();
      const {data,error}=await client.rpc("amimaper_login_gate");
      if(error || !["ready","mfa_required","password_change_required","review_required"].includes(data))throw Error("Login unavailable");
      if(data!=="ready"){setLoginGate(data);return;}
    }
    await enterVerifiedWorkerMap();
    setLoginGate(null);
  };
  const continueLoginGate=async()=>{
    if(previewBusyRef.current)return;
    setPreviewTransition(true);
    try {await enterPreviewAfterGate();}
    catch {
      secureMapActiveRef.current=false;invalidateExcelCache();setData([]);setCurrentUser(null);setLoginGate(null);
      try{await signOutPreview();}catch{}
      alert("인증 상태를 확인할 수 없습니다. 다시 로그인해주세요.");
    } finally{setPreviewTransition(false);}
  };

  /** 🔐 수동 로그인 처리 **/
  const handleLogin = async (e) => {
    e.preventDefault();
    if (AUTH_PREVIEW) {
      if (previewBusyRef.current) return;
      setPreviewTransition(true);
      try {
        await signInPreview(user.trim(), password);
        if (AUTH_MAP_PREVIEW) await enterPreviewAfterGate();
        else setPreviewUser(await restorePreviewSession());
      } catch {
        secureMapActiveRef.current = false;
        if (AUTH_MAP_PREVIEW) { invalidateExcelCache(); setData([]); setCurrentUser(null); }
        setPreviewUser(null);
        setLoginGate(null);
        try { await signOutPreview(); } catch {}
        alert("신규 인증 테스트 로그인 실패");
      }
      finally { setPassword(""); setPreviewTransition(false); }
      return;
    }
    debugLog("[DEBUG][LOGIN] 로그인 시도");

    const { data: users, error } = await supabase
      .from("users")
      .select("*")
      .eq("id", user);

    if (error) {
      debugError("[ERROR][LOGIN] Supabase 오류:", error.message);
      return alert("로그인 오류 발생");
    }

    if (users && users.length > 0 && users[0].password === password) {
      const userData = users[0];
      debugLog("[DEBUG][LOGIN] ✅ 로그인 성공");

      // ✅ 로컬에 user id 저장 → 다음 접속 시 자동 로그인에 사용
      try {
        localStorage.setItem("amimap_user_id", userData.id);
        debugLog("[DEBUG][AUTH] 로컬스토리지에 사용자 ID 저장:", userData.id);
      } catch (err) {
        debugWarn("[WARN][AUTH] 로컬스토리지 저장 실패:", err?.message);
      }

      setCurrentUser(userData);
      await loadData(userData.data_file);
      setLoggedIn(true);
    } else {
      debugWarn("[DEBUG][LOGIN] ❌ 로그인 실패");
      alert("로그인 실패");
    }
  };

  /** 🔓 로그아웃 처리 **/
  const handleLogout = () => {
    if (AUTH_MAP_PREVIEW) {
      secureMapActiveRef.current = false;
      secureAuthIdRef.current = null;
      setLoginGate(null);
      setPreviewTransition(true);
      metersFetchSeqRef.current++;
      customMarkersFetchSeqRef.current++;
      invalidateExcelCache();
      // Existing synchronous cleanup below removes all map state immediately.
      // Reload after sign-out also clears the phone-support module cache.
      void signOutPreview().then(() => window.location.reload()).catch(() => { alert("인증 로그아웃 실패: 다시 시도해주세요."); setPreviewTransition(false); });
    }
    debugLog("[DEBUG][AUTH] 로그아웃");

    // ✅ 자동 로그인 방지: 저장된 사용자 ID 제거
    try {
      localStorage.removeItem("amimap_user_id");
      debugLog("[DEBUG][AUTH] 로컬스토리지 사용자 ID 제거 완료");
    } catch (err) {
      debugWarn("[WARN][AUTH] 로컬스토리지 삭제 실패:", err?.message);
    }

    // ✅ 현재 지도/위치/오버레이 상태만 정리하고, 기존 기능 로직은 유지
    try {
      if (myLocationWatchIdRef.current != null && navigator.geolocation) {
        navigator.geolocation.clearWatch(myLocationWatchIdRef.current);
      }
    } catch {}
    myLocationWatchIdRef.current = null;

    try { myLocationOverlayRef.current?.setMap(null); } catch {}
    myLocationOverlayRef.current = null;
    myLocationArrowElRef.current = null;
    myLastPosRef.current = null;
    myLastHeadingRef.current = null;

    try { markersRef.current.forEach((m) => m.setMap(null)); } catch {}
    markersRef.current = [];

    try { addressOverlaysRef.current.forEach((ov) => ov.setMap(null)); } catch {}
    addressOverlaysRef.current = [];

    try { otherUserOverlays.current.forEach((ov) => ov.setMap(null)); } catch {}
    otherUserOverlays.current = [];

    try { clearCustomMarkerObjects(); } catch {}
    try { cleanupDraftMarker(); } catch {}
    try { closeCustomEditOverlay(); } catch {}
    try { clearSearchTemp(); } catch {}
    try {
      const ov = getActiveOverlay();
      if (ov) ov.setMap(null);
      setActiveOverlay(null);
    } catch {}

    overlayByKeyRef.current.clear();
    meterToKeyRef.current.clear();
    labelByKeyRef.current.clear();
    metersCacheRef.current.clear();
    buildingNameCacheRef.current.clear();

    setIsAddMarkerMode(false);
    setCustomMarkers([]);
    setSearchPanelOpen(false);
    setSearchOpen(false);
    setSearchResults([]);
    setSearchText("");
    setFilterPanelOpen(false);
    setNoCoordModalOpen(false);

    setScreen("map");
    setMap(null);
    setData([]);
    dataRef.current = [];
    setGeoCache({});
    setCounts({ 완료: 0, 불가: 0, 미방문: 0 });
    setCurrentUser(null);
    setUser("");
    setPassword("");
    setLoggedIn(false);
  };


  // Isolated authenticated map: recheck on return and periodically while visible.
  // Auth event callbacks never await Supabase methods.
  useEffect(() => {
    if (!AUTH_MAP_PREVIEW || !loggedIn || !currentUser) return;
    let disposed = false, pending = false;
    const verify = async () => {
      if (disposed || pending || !secureMapActiveRef.current || document.visibilityState === "hidden") return;
      pending = true;
      try { await verifiedActiveMapProfile(getWorkPreviewClient(), currentUser); }
      catch {
        if (!disposed && secureMapActiveRef.current) handleLogout();
      } finally { pending = false; }
    };
    window.addEventListener("focus", verify);
    document.addEventListener("visibilitychange", verify);
    const timer = window.setInterval(verify, 60000);
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener("focus", verify); document.removeEventListener("visibilitychange", verify); };
  }, [loggedIn, currentUser]);

  /** 🔐 앱 시작 시 자동 로그인 시도 **/
  useEffect(() => {
    const autoLogin = async () => {
      if (AUTH_PREVIEW) {
        if (AUTH_MAP_PREVIEW) {
          if (secureRestoreAttemptedRef.current || loggedIn) return;
          secureRestoreAttemptedRef.current = true;
          if (previewBusyRef.current) return;
          setPreviewTransition(true);
          try { if (await restorePreviewSession()) await enterPreviewAfterGate(); }
          catch { secureMapActiveRef.current=false; invalidateExcelCache(); setData([]); setCurrentUser(null); setLoginGate(null); try { await signOutPreview(); } catch {} }
          finally { setPreviewTransition(false); }
        } else {
          try { setPreviewUser(await restorePreviewSession()); }
          catch { setPreviewUser(null); }
        }
        return;
      }
      if (loggedIn) {
        debugLog("[DEBUG][AUTH] 이미 로그인 상태 — 자동 로그인 스킵");
        return;
      }

      let savedId = null;
      try {
        savedId = localStorage.getItem("amimap_user_id");
      } catch (err) {
        debugWarn("[WARN][AUTH] 로컬스토리지 접근 실패:", err?.message);
      }

      if (!savedId) {
        debugLog("[DEBUG][AUTH] 저장된 사용자 ID 없음 — 자동 로그인 안 함");
        return;
      }

      debugLog("[DEBUG][AUTH] 자동 로그인 시도 — 저장된 ID:", savedId);

      const { data: users, error } = await supabase
        .from("users")
        .select("*")
        .eq("id", savedId);

      if (error) {
        debugError(
          "[ERROR][AUTH] 자동 로그인 중 Supabase 오류:",
          error.message
        );
        return;
      }

      if (!users || users.length === 0) {
        debugWarn(
          "[WARN][AUTH] 저장된 ID에 해당하는 사용자를 찾지 못함 → 로컬 정보 제거"
        );
        try {
          localStorage.removeItem("amimap_user_id");
        } catch {}
        return;
      }

      const userData = users[0];
      debugLog("[DEBUG][AUTH] ✅ 자동 로그인 성공");

      setCurrentUser(userData);
      await loadData(userData.data_file);
      setLoggedIn(true);
    };

    autoLogin();
  }, [loggedIn]);

  /** Excel 데이터 로드 **/
  const loadData = async (fileName) => {
    try {
      if (!hasUsableDataFile(fileName)) {
        debugLog("[DEBUG][DATA] 📂 사용할 엑셀 파일이 없어 로드를 건너뜀:", fileName);
        setData([]);
        return;
      }
      debugLog("[DEBUG][DATA] 📂 엑셀 로드 시작:", fileName);
      const { data: excelBlob, error } = await supabase.storage
        .from("excels")
        .download(fileName);
      if (error) throw error;

      const blob = await excelBlob.arrayBuffer();
      const workbook = XLSX.read(blob, { type: "array" });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(sheet);
      debugLog("[DEBUG][DATA] 📊 엑셀 데이터:", json.length, "행");

      // 1) 엑셀에서는 상태(status)를 더 이상 쓰지 않음
      const baseData = json.map((r) => ({
        meter_id: normalizeMeterId(r["계기번호"]),
        address: r["주소"],
        road_address: r["도로명주소"] || "",
        building_name: r["건물명"] || "",          // ✅ 추가 (Python이 만든 엑셀 컬럼)
        inipju_digital: r["인입주전산화"] ?? "",   // ✅ 추가: 엑셀 업로드 컬럼
        inipju: r["인입주"] ?? "",                 // ✅ 추가: 엑셀 업로드 컬럼
        comm_type: r["통신방식"] || "",
        list_no: r["리스트번호"] || "",
        modem_mac: String(r["모뎀MAC"] ?? "").trim(),
        ms_role: String(r["M/S"] ?? "").trim().toUpperCase(),
        contract_type: r["계약종별"] || "",
        lat: r["lat"] ?? r["위도"] ?? null,
        lng: r["lng"] ?? r["경도"] ?? null,
      }));



      // ✅ 2) DB에서 최신 상태를 "엑셀에 있는 meter_id들만" 읽어오기 (전체 select(*) 금지)
const excelIds = new Set(baseData.map((x) => normalizeMeterId(x.meter_id)).filter(Boolean));
const rows = (await fetchMeterStatusRowsForFile(fileName)).filter(
  (row) => excelIds.has(normalizeMeterId(row.meter_id))
);

const latestMap = {};
rows.forEach((d) => {
  const key = normalizeMeterId(d.meter_id);
  if (!latestMap[key] || new Date(d.updated_at) > new Date(latestMap[key].updated_at)) {
    latestMap[key] = d;
  }
});



      // 3) 상태는 "DB 값 > 없으면 미방문" 이라는 한 가지 규칙만 사용
      const merged = baseData.map((x) => {
        const key = normalizeMeterId(x.meter_id);
        const m = latestMap[key];
        return {
          ...x,
          status: m?.status || "미방문",
        };
      });

      setData(merged);

      debugLog("[DEBUG][DATA] ✅ 병합 완료:", merged.length);
      requestFullRender.current();
    } catch (e) {
      debugError("[ERROR][DATA] 엑셀 로드 실패:", e.message);
      if (AUTH_MAP_PREVIEW) throw e;
    }
  };

  /** Kakao 지도 초기화 **/
  useEffect(() => {
    if (!loggedIn || screen !== "map") return;
    debugLog("[DEBUG][MAP] 🗺️ Kakao 지도 로드 중...");

    const initMap = () => {
      const mapContainer = document.getElementById("map");
      if (!mapContainer || !window.kakao?.maps) return;

      const mapInstance = new window.kakao.maps.Map(mapContainer, {
        center: new window.kakao.maps.LatLng(37.5665, 126.978),
        level: 5,
      });

      setMap(mapInstance);

      setTimeout(() => {
        try {
          mapInstance.relayout?.();
        } catch {}
      }, 0);
    };

    if (window.kakao?.maps) {
      initMap();
      return;
    }

    let script = document.querySelector('script[data-amimap-kakao="true"]');
    if (!script) {
      script = document.createElement("script");
      script.setAttribute("data-amimap-kakao", "true");
      script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_KEY}&autoload=false&libraries=services`;
      script.onload = () => window.kakao.maps.load(initMap);
      document.head.appendChild(script);
      return;
    }

    script.onload = () => window.kakao.maps.load(initMap);
  }, [loggedIn, screen]);
  

  useEffect(() => {
  if (!map || !window.kakao?.maps) return;
  if (!hasUsableDataFile(currentUser?.data_file)) return;

  const syncInViewOnce = async () => {
    debugCount("[DEBUG][FETCH] initial sync in view");

    const b = map.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();

    const swLat = sw.getLat();
    const swLng = sw.getLng();
    const neLat = ne.getLat();
    const neLng = ne.getLng();

    const visibleIds = [];
    for (const row of dataRef.current) {
      const latN = parseFloat(row?.lat);
      const lngN = parseFloat(row?.lng);
      if (!Number.isFinite(latN) || !Number.isFinite(lngN)) continue;

      if (latN >= swLat && latN <= neLat && lngN >= swLng && lngN <= neLng) {
        visibleIds.push(row.meter_id);
      }
    }

    await fetchLatestStatus(visibleIds);
  };

  // ✅ 초기 지도 표시 직후 1회만 최신화
  syncInViewOnce();
}, [map, currentUser?.data_file]);




  /** Supabase에서 geoCache 파일 로드 (지오코딩 결과 JSON) **/
  useEffect(() => {
    if (!loggedIn || !currentUser) return;
    if (!GEO_CACHE_FILE) {
      setGeoCache({});
      return;
    }

    const loadGeoCache = async () => {
      try {
        debugLog(`[DEBUG][CACHE] 📦 캐시 불러오기 시도: ${GEO_CACHE_FILE}`);
        const { data: cacheBlob, error } = await supabase.storage
          .from("excels")
          .download(GEO_CACHE_FILE);

        if (error) {
          debugWarn("[DEBUG][CACHE] ❌ 캐시 없음 — 새로 생성 예정");
          setGeoCache({});
          return;
        }

        debugLog(
          `[DEBUG][CACHE] ✅ Blob 수신 완료 — 크기: ${cacheBlob.size.toLocaleString()} bytes`
        );

        const arrayBuffer = await cacheBlob.arrayBuffer();
        debugLog(
          `[DEBUG][CACHE] ✅ ArrayBuffer 생성 완료 — 길이: ${arrayBuffer.byteLength.toLocaleString()}`
        );

        const decoder = new TextDecoder("utf-8");
        const text = decoder.decode(arrayBuffer);
        debugLog(
          `[DEBUG][CACHE] ✅ TextDecoder 변환 완료 — 문자열 길이: ${text.length.toLocaleString()}`
        );

        debugLog("[DEBUG][CACHE] 📄 JSON 시작 부분 미리보기 ↓");
        debugLog(text.slice(0, 300));
        debugLog("[DEBUG][CACHE] 📄 JSON 끝 부분 미리보기 ↓");
        debugLog(text.slice(-300));

        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          debugError("[ERROR][CACHE] ❌ JSON 파싱 실패:", err.message);
          debugLog("[DEBUG][CACHE] ⚠️ 텍스트 일부:", text.slice(0, 500));
          return;
        }

        let unwrapDepth = 0;
        while (
          Object.keys(parsed).length === 1 &&
          typeof parsed[Object.keys(parsed)[0]] === "object"
        ) {
          parsed = parsed[Object.keys(parsed)[0]];
          unwrapDepth++;
        }

        if (unwrapDepth > 0) {
          debugLog(`[DEBUG][CACHE] ⚙️ 중첩 구조 ${unwrapDepth}회 언랩 처리됨`);
        }

        const keyCount = Object.keys(parsed).length;
        debugLog(`[DEBUG][CACHE] ✅ ${keyCount}개 캐시 로드`);

        if (keyCount < 50) {
          debugWarn(
            "[WARN][CACHE] ⚠️ 캐시 수가 비정상적으로 적음 — JSON 일부만 읽혔을 수 있음"
          );
        }

        const sampleKeys = Object.keys(parsed).slice(0, 5);
        debugLog("[DEBUG][CACHE] 🔍 샘플 키 5개:", sampleKeys);

        const cleanedCache = {};
        Object.entries(parsed).forEach(([k, v]) => {
          const cleanKey = k.trim().replace(/\s+/g, " ");
          cleanedCache[cleanKey] = v;
        });
        setGeoCache(cleanedCache);

        requestFullRender.current();
      } catch (err) {
        debugError("[ERROR][CACHE] 캐시 로드 실패:", err.message);
      }
    };

    loadGeoCache();
  }, [loggedIn, currentUser]);



  /** 주소 → 좌표 변환 (Python 캐시만 사용, Kakao 지오코딩 호출 X) **/
  const geocodeAddress = async (address) => {
    if (!address || address.trim() === "") {
      debugWarn("[WARN][GEO] 주소 비어있음");
      return null;
    }
    if (geoCache[address]) {
      debugLog(`[DEBUG][GEO] 💾 캐시 HIT: ${address}`);
      return geoCache[address];
    }
    debugWarn(`[WARN][GEO] ❌ 캐시에 없는 주소 → ${address}`);
    return null;
  };

  /** 지도 타입 전환 **/
  const toggleMapType = () => {
    if (!map) return;
    const newType = mapType === "ROADMAP" ? "HYBRID" : "ROADMAP";
    map.setMapTypeId(
      newType === "ROADMAP"
        ? window.kakao.maps.MapTypeId.ROADMAP
        : window.kakao.maps.MapTypeId.HYBRID
    );
    debugLog(`[DEBUG][MAP] 🗺️ 지도 타입 변경 → ${newType}`);
    setMapType(newType);
  };

  const startNavigation = (destLabel, destLat, destLng) => {
  if (!Number.isFinite(destLat) || !Number.isFinite(destLng)) {
    alert("목적지 좌표가 올바르지 않습니다.");
    return;
  }

  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");

  if (!navigator.geolocation) {
    const fallbackUrl = isMobile
      ? `https://m.map.kakao.com/scheme/look?p=${destLat},${destLng}`
      : `https://map.kakao.com/link/to/${encodeURIComponent(destLabel)},${destLat},${destLng}`;

    window.location.href = fallbackUrl;
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const curLat = Number(pos.coords.latitude);
      const curLng = Number(pos.coords.longitude);

      if (!Number.isFinite(curLat) || !Number.isFinite(curLng)) {
        const fallbackUrl = isMobile
          ? `https://m.map.kakao.com/scheme/look?p=${destLat},${destLng}`
          : `https://map.kakao.com/link/to/${encodeURIComponent(destLabel)},${destLat},${destLng}`;

        window.location.href = fallbackUrl;
        return;
      }

      // ✅ 모바일: 카카오 공식 모바일웹 스킴 사용
      if (isMobile) {
        const mobileRouteUrl =
          `https://m.map.kakao.com/scheme/route?sp=${curLat},${curLng}` +
          `&ep=${destLat},${destLng}&by=car`;

        window.location.href = mobileRouteUrl;
        return;
      }

      // ✅ PC: 기존 웹 길찾기 링크 사용
      const pcRouteUrl =
        `https://map.kakao.com/link/from/${encodeURIComponent("현재위치")},${curLat},${curLng}` +
        `/to/${encodeURIComponent(destLabel)},${destLat},${destLng}`;

      window.open(pcRouteUrl, "_blank", "noopener,noreferrer");
    },
    (err) => {
      debugWarn("[WARN][NAVI] 현재 위치를 가져오지 못함:", err?.message);

      const fallbackUrl = isMobile
        ? `https://m.map.kakao.com/scheme/look?p=${destLat},${destLng}`
        : `https://map.kakao.com/link/to/${encodeURIComponent(destLabel)},${destLat},${destLng}`;

      window.location.href = fallbackUrl;
    },
    {
      enableHighAccuracy: true,
      timeout: 5000,
      maximumAge: 10000,
    }
  );
};


  
  /** 마커 개수 필터 적용 버튼 **/
  const handleApplyFilter = () => {
    debugLog("[DEBUG][FILTER] 적용 시도, minMarkerCount =", minMarkerCount);
    requestFullRender.current();
  };

/** 최신 상태 가져오기 (DB 읽기 - 필요한 것만) **/
const fetchLatestStatus = async (meterIds = null) => {
  try {
    debugLog("[DEBUG][SYNC] 🔄 최신 상태 동기화...");

    const ids = meterIds
      ? meterIds.map(normalizeMeterId).filter(Boolean)
      : dataRef.current.map((d) => normalizeMeterId(d.meter_id)).filter(Boolean);

    await fetchMetersStatusByIds(ids);

    // ✅ 기존 최신화 타이밍에 임의 마커도 같이 최신화(실시간 X, 내부 throttling)
    await fetchCustomMarkersFromDB(false);

    debugLog("[DEBUG][SYNC] ✅ 최신 상태 반영 완료");
  } catch (err) {
    debugError("[ERROR][SYNC] 상태 갱신 실패:", err.message);
  }
};


  // ✅ 현재 화면(bounds) 안에 있는 meter_id 전부 뽑기 (좌표 있는 것만)
const getVisibleMeterIds = () => {
  if (!map) return [];

  const b = map.getBounds();
  const sw = b.getSouthWest();
  const ne = b.getNorthEast();

  const swLat = sw.getLat();
  const swLng = sw.getLng();
  const neLat = ne.getLat();
  const neLng = ne.getLng();

  const ids = [];
  for (const row of dataRef.current) {
    const latN = parseFloat(row?.lat);
    const lngN = parseFloat(row?.lng);

    if (!Number.isFinite(latN) || !Number.isFinite(lngN)) continue;

    if (
      latN >= swLat && latN <= neLat &&
      lngN >= swLng && lngN <= neLng
    ) {
      ids.push(row.meter_id);
    }
  }


  return Array.from(new Set(ids.map(normalizeMeterId))).filter(Boolean);
};


  // ✅ 검색 결과로 이동
const moveToSearchResult = async (item) => {
  if (!map || !window.kakao?.maps) return;

  const lat = parseFloat(item?.lat);
  const lng = parseFloat(item?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const p = new window.kakao.maps.LatLng(lat, lng);

  // ✅ geocode 결과(=마커 없는 주소검색)
  if (item?.kind === "geocode") {
    try {
      const cur = map.getLevel();
      if (cur > 5) map.setLevel(5);
    } catch {}

    map.panTo(p);

    setSearchOpen(false);
    setSearchPanelOpen(false);

    // ✅ 임시 핀/라벨 표시
    setTimeout(() => {
      showSearchTemp(lat, lng, item.address || "검색 위치");
    }, 150);

    try { document.activeElement?.blur?.(); } catch {}
    return;
  }

  // ✅ 기존(데이터 내 마커 검색) 로직
  try {
    const cur = map.getLevel();
    if (cur > 5) map.setLevel(5);
  } catch {}

  map.panTo(p);

  setSearchOpen(false);
  setSearchPanelOpen(false);

  setTimeout(() => {
    try { fetchLatestStatus(); } catch {}
  }, 350);

  try { document.activeElement?.blur?.(); } catch {}
};


  // ✅ 데이터(마커) 검색 실패 시: 카카오 주소검색 fallback
const searchAddressFallback = (qRaw) => {
  const q = (qRaw || "").trim();
  if (!q) return;

  if (!window.kakao?.maps?.services) {
    alert("주소 검색 서비스를 불러오지 못했습니다. (libraries=services 확인)");
    return;
  }

  const geocoder = new window.kakao.maps.services.Geocoder();

  geocoder.addressSearch(q, (res, status) => {
    if (status !== window.kakao.maps.services.Status.OK || !res?.length) {
      alert("검색 결과가 없습니다.");
      setSearchOpen(false);
      return;
    }

    const list = res.slice(0, 25).map((r, i) => {
      const lat = parseFloat(r.y);
      const lng = parseFloat(r.x);

      const road = r.road_address?.address_name || "";
      const jibun = r.address_name || "";
      const title = road || jibun || q;

      return {
        kind: "geocode",
        key: `geo_${r.x}_${r.y}_${i}`,
        lat,
        lng,
        address: title,
        address_sub: road ? jibun : "",
        meter_id: "",
        list_no: "",
        count: 1,
      };
    });

    setSearchResults(list);
    setSearchOpen(true);

    if (list.length === 1) moveToSearchResult(list[0]);
  });
};


// ✅ 검색 실행
const runSearch = () => {
  const qRaw = (searchText || "").trim();
  if (!qRaw) {
    setSearchResults([]);
    setSearchOpen(false);
    return;
  }

  const qList = qRaw; // 리스트번호는 원문 기준 includes
  const qMeter = normalizeMeterId(qRaw); // 계기번호는 normalize 기준
  const qAddr = qRaw.replace(/\s+/g, "").toLowerCase(); // 주소는 공백 제거 + 소문자

  // 최신 per meter만(중복 방지)
  const latestPerMeter = new Map();
  for (const r of dataRef.current || []) {
    const mid = normalizeMeterId(r?.meter_id);
    if (!mid) continue;
    if (!latestPerMeter.has(mid)) latestPerMeter.set(mid, r);
  }

  const matches = [];
  for (const r of latestPerMeter.values()) {
    const listNo = String(r?.list_no ?? "").trim();
    const meter = normalizeMeterId(r?.meter_id);
    const addr1 = String(r?.address ?? "").trim();
    const addr2 = String(r?.road_address ?? "").trim();

    const addrNorm1 = addr1.replace(/\s+/g, "").toLowerCase();
    const addrNorm2 = addr2.replace(/\s+/g, "").toLowerCase();

    const hit =
      (listNo && listNo.includes(qList)) ||
      (meter && qMeter && meter.includes(qMeter)) ||
      ((addrNorm1 && qAddr && addrNorm1.includes(qAddr)) ||
       (addrNorm2 && qAddr && addrNorm2.includes(qAddr)));

    if (hit) matches.push(r);
  }

  const matchedTotal = matches.length;

  // 같은 마커(같은 좌표)로 묶기 (좌표 없는 건 제외)
  const byKey = new Map();
  for (const r of matches) {
    const latN = parseFloat(r?.lat);
    const lngN = parseFloat(r?.lng);
    if (!Number.isFinite(latN) || !Number.isFinite(lngN)) continue;

    const key = `${latN},${lngN}`;
    const prev = byKey.get(key);
    if (!prev) byKey.set(key, { row: { ...r, lat: latN, lng: lngN }, count: 1 });
    else prev.count += 1;
  }


  const results = Array.from(byKey.values()).map((x) => ({
  key: `${x.row.lat},${x.row.lng}`,
  lat: x.row.lat,
  lng: x.row.lng,
  address: pickAddress(x.row), // ✅ 변경
  meter_id: x.row.meter_id,
  list_no: x.row.list_no,
  count: x.count,
}));


  results.sort((a, b) => b.count - a.count);

  setSearchResults(results);
  setSearchOpen(true);

  if (results.length === 1) {
    moveToSearchResult(results[0]);
    return;
  }

  if (results.length === 0) {
  // 데이터엔 있지만 좌표가 없는 경우
  if (matchedTotal > 0) {
    alert("검색 결과는 있지만 좌표가 없어 이동할 수 없습니다.");
    setSearchOpen(false);
    return;
  }

  // ✅ 데이터/마커에 없으면 카카오 주소검색으로 이동
  searchAddressFallback(qRaw);
  return;
  }

};


  // ✅ 상태 필터/주소라벨 토글 바뀌면 지도 다시 반영
  useEffect(() => {
  if (!map) return;
  requestFullRender.current();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilters, meterTypeFilters, commTypeFilters, showAddressLabels, useRoadAddress]);

  


  // ✅ 검색 결과 바깥 클릭 시 닫기
  useEffect(() => {
    const onDocDown = (e) => {
      const root = document.getElementById("amimap-searchbox");
      if (!root) return;
      if (!root.contains(e.target)) setSearchOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, []);



  // ✅ 거리 계산 함수 (미터 단위)
  const distanceInMeters = (lat1, lon1, lat2, lon2) => {
    const R = 6371000; // 지구 반경 (m)
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c; // 미터 단위로 반환
  };
  
  // ✅ 좌표 -> 건물명(아파트/빌라/상가/주택명 등) 가져오기
  const fetchBuildingNameByCoords = (lat, lng) => {
    return new Promise((resolve) => {
      try {
        if (!window.kakao?.maps?.services) return resolve("");
        
        const geocoder = new window.kakao.maps.services.Geocoder();

        // ⚠️ Kakao는 (lng, lat) 순서
        geocoder.coord2Address(lng, lat, (res, status) => {
          if (status !== window.kakao.maps.services.Status.OK || !res?.length) {
            return resolve("");
          }
          const road = res[0]?.road_address;
          const bname = String(road?.building_name || "").trim();
          resolve(bname);
        });
      } catch {
        resolve("");
      }
    });
  };

    // ✅ 계약종별이 농사/농사용인지 판별
  const isFarmingContract = (v) => {
    const s = String(v ?? "").replace(/\s+/g, "").trim(); // 공백 제거
    return s === "농사" || s === "농사용";
  };

  // ✅ 상태 + 농사 포함 여부 -> 마커 색
  const FARMING_YELLOW = "#f1c40f"; // 기존 변수 유지
  const DEFAULT_UNVISITED_ORANGE = "#ff8c00";

  const getMarkerColor = (status, hasFarming) => {
    const rawStatus = normalizeStatusValue(status);

    // ✅ 최종 상태 흐름
    //    미방문(주황/농사용 노랑) -> 교체(파랑) -> 완료(초록) | 불가(빨강)
    //    * 사용자 역할과 무관하게 동일 색상 적용
    //    * 농사/농사용은 모든 작업자에게 "미방문" 상태이면서 색상만 노란색으로 표시
    if (rawStatus === "완료") return "green";
    if (rawStatus === "불가") return "red";
    if (rawStatus === "교체") return "blue";

    if (hasFarming) return FARMING_YELLOW;
    return DEFAULT_UNVISITED_ORANGE;
  };
  
  // ✅ overlay 색상만 변경 (농사 미방문은 노란색)
  const setOverlayColor = (overlay, status) => {
    const el = overlay?.getContent?.();
    if (!el) return;
    
    const hasFarming = !!overlay.__hasFarming; // ✅ 마커 생성 시 저장한 값 사용
    el.style.background = getMarkerColor(status, hasFarming);
    el.style.transition = "background 0.3s ease";
  };


  // ✅ (추가) meterIds가 속한 마커들만 찾아서 색만 업데이트
  const updateMarkerColorsByMeterIds = (meterIds, latestMap = null) => {
    if (!meterIds || meterIds.length === 0) return;

    // ⚠️ 상태/계기타입 필터가 켜져 있으면 표시/숨김이 바뀔 수 있으니 전체 렌더가 안전
    if (isStatusFilterActive || isMeterTypeFilterActive || isCommTypeFilterActive) {
      requestFullRender.current();
      return;
    }


    const keys = new Set();
    for (const id of meterIds) {
      const key = meterToKeyRef.current.get(normalizeMeterId(id));
      if (key) keys.add(key);
    }

    for (const key of keys) {
      const ov = overlayByKeyRef.current.get(key);
      if (!ov) continue;

      // 이 마커에 묶인 계기들 중 아무거나 최신 status를 하나 찾음
      let st = null;
      const mids = ov.__meterIds || [];

      for (const mid of mids) {
        const norm = normalizeMeterId(mid);
        const r = (latestMap && latestMap.get(norm)) || metersCacheRef.current.get(norm);
        if (r?.status) { st = r.status; break; }
      }

      if (!st && mids[0]) {
        const row = dataRef.current.find(
          (d) => normalizeMeterId(d.meter_id) === normalizeMeterId(mids[0])
        );
        st = row?.status;
      }

      if (st) setOverlayColor(ov, st);
    }
  };


  const renderMarkersPartial = (coords, newStatus) => {
  const RADIUS = 1000; // 1km
  const lat = Number(coords.lat);
  const lng = Number(coords.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  let updatedCount = 0;

  markersRef.current.forEach((overlay) => {
    const mLat = Number(overlay.__lat);
    const mLng = Number(overlay.__lng);

    if (!Number.isFinite(mLat) || !Number.isFinite(mLng)) return;

    const d = distanceInMeters(lat, lng, mLat, mLng);

    if (d <= RADIUS) {
      const el = overlay.getContent();
      if (!el) return;

      const hasFarming = !!overlay.__hasFarming;
      const color = getMarkerColor(newStatus, hasFarming);

      el.style.background = color;
      el.style.transition = "background 0.3s ease";

      updatedCount++;
    }
  });

  debugLog(`[DEBUG][MAP] 🟢 반경 1km 내 ${updatedCount}개 마커 색상만 변경`);
};


  /** ✅ geoCache 매칭 (엑셀 address ↔ JSON 좌표) **/
  useEffect(() => {
    if (!geoCache || Object.keys(geoCache).length === 0) return;
    if (!data || data.length === 0) return;

    debugLog("[DEBUG][GEO] 🔄 geoCache 매칭 시작 (유사 주소 매칭 포함)");

    const normalizeAddr = (str) =>
      str
        ?.toString()
        .trim()
        .replace(/\s+/g, " ")
        .replace(/\u3000/g, " ")
        .replace(/\r|\n|\t/g, "")
        .replace(/번지/g, "")
        .replace(/ /g, ""); // ✅ 모든 공백 완전 제거

    const normalizedCacheEntries = Object.entries(geoCache).map(([k, v]) => [
      normalizeAddr(k),
      v,
    ]);

    let matchedCount = 0;
    const failedSamples = [];

    const matchedData = data.map((row, idx) => {
      const addr = normalizeAddr(row.address);
      if (!addr) {
        return {
          ...row,
          lat: row?.lat ?? null,
          lng: row?.lng ?? null,
          road_address: row.road_address || "",
          building_name: row.building_name || "",
        };
      }

      // 1단계: 완전 일치
      const exact = normalizedCacheEntries.find(([key]) => key === addr);
      if (exact) {
        matchedCount++;
        return {
          ...row,
          lat: parseFloat(exact[1].lat),
          lng: parseFloat(exact[1].lng),
          road_address: exact[1].road_address || row.road_address || "",
          building_name: exact[1].building_name || row.building_name || "",
        };
      }

      // 2단계: 부분 포함
      const partial = normalizedCacheEntries.find(
        ([key]) => key.includes(addr) || addr.includes(key)
      );
      if (partial) {
        matchedCount++;
        return {
          ...row,
          lat: parseFloat(partial[1].lat),
          lng: parseFloat(partial[1].lng),
          road_address: partial[1].road_address || row.road_address || "",
          building_name: partial[1].building_name || row.building_name || "",
        };
      }

      // 3단계: 비슷한 문자열 (동 이름 + 끝쪽 숫자 비교 등)
      const parts = addr.split(" ");
      const dongName = parts[2] || parts[1] || parts[0];
      const similar = normalizedCacheEntries.find(([key]) => {
        return key.includes(dongName) && key.slice(-5) === addr.slice(-5);
      });
      if (similar) {
        matchedCount++;
        return {
          ...row,
          lat: parseFloat(similar[1].lat),
          lng: parseFloat(similar[1].lng),
          road_address: similar[1].road_address || row.road_address || "",
          building_name: similar[1].building_name || row.building_name || "",
        };
      }

      // 매칭 실패 샘플 기록
      if (failedSamples.length < 15) {
        failedSamples.push({
          excel: row.address,
          exampleCacheKey: normalizedCacheEntries[idx]?.[0],
        });
      }

      return {
        ...row,
        lat: row?.lat ?? null,
        lng: row?.lng ?? null,
        road_address: row.road_address || "",
        building_name: row.building_name || "",
      };
    });

    debugLog(
      `[DEBUG][GEO] ✅ geoCache 매칭 완료: ${matchedCount}/${matchedData.length}건`
    );
    if (failedSamples.length > 0) {
      debugGroupCollapsed("[DEBUG][GEO] ❌ 매칭 실패 샘플");
      debugTable(failedSamples);
      debugGroupEnd();
    }

    const hasLayoutChange = matchedData.some((row, idx) => {
      const prev = data[idx] || {};
      return (
        String(prev?.lat ?? "") !== String(row?.lat ?? "") ||
        String(prev?.lng ?? "") !== String(row?.lng ?? "") ||
        String(prev?.road_address ?? "") !== String(row?.road_address ?? "") ||
        String(prev?.building_name ?? "") !== String(row?.building_name ?? "")
      );
    });

    if (!hasLayoutChange) return;

    setData(matchedData);

    // ✅ 좌표/그룹(레이아웃)이 바뀐 순간만 전체 렌더 필요 신호
    setLayoutVersion((v) => v + 1);
  }, [geoCache, data]);


  /** 마커 렌더링 **/
  const renderMarkers = async () => {
    try {
      if (!map || !data.length) {
        debugWarn("[DEBUG][MAP] ❌ 지도나 데이터가 아직 준비되지 않음");
        return;
      }

      debugLog("[DEBUG][MAP] 🔄 마커 렌더링 시작...");

      // ✅ 마커 개수 필터 값 파싱 (입력 비었거나 0 이하면 필터 끔)
      const threshold = parseInt(minMarkerCount, 10);
      const useSizeFilter = !isNaN(threshold) && threshold > 0;
      if (useSizeFilter) {
        debugLog(
          `[DEBUG][FILTER] 최소 ${threshold}개 이상인 마커만 표시`
        );
      } else {
        debugLog("[DEBUG][FILTER] 필터 미사용(전체 표시)");
      }

      // 기존 마커 제거
      markersRef.current.forEach((m) => m.setMap(null));
      markersRef.current = [];

      // ✅ (추가) 인덱스 초기화
      overlayByKeyRef.current.clear();
      meterToKeyRef.current.clear();
      labelByKeyRef.current.clear(); // ✅ 추가

      // 🔹 기존 주소 라벨 제거
      addressOverlaysRef.current.forEach((ov) => ov.setMap(null));
      addressOverlaysRef.current = [];

      const grouped = {};
      
      // ✅ meter_id 기준 최신 데이터만 유지 (counts는 useEffect([data])가 담당)
      const latestPerMeter = {};
      data.forEach((d) => {
        if (!latestPerMeter[d.meter_id]) latestPerMeter[d.meter_id] = d;
      });
      
      const allRowsForMap = Object.values(latestPerMeter);
      // ✅ [] 이면 전체로 취급
      const statusSet = statusFilters.length ? new Set(statusFilters) : null;
      const typeSet = meterTypeFilters.length ? new Set(meterTypeFilters) : null;
      const commSet = commTypeFilters.length ? new Set(commTypeFilters) : null;

      // ✅ 필터는 "좌표 그룹을 보일지"만 판단합니다.
      //    같은 좌표에 조건과 맞는 계기번호가 1개라도 있으면,
      //    해당 좌표의 전체 계기번호를 마커 숫자/팝업에 그대로 표시합니다.
      const rowPassesMapFilters = (r) => {
        const visibleStatus = getVisibleStatusByRole(r?.status, currentUserRole);
        const okStatus = !statusSet || statusSet.has(visibleStatus);
        const okType = !typeSet || typeSet.has(getMeterType(r.meter_id));
        const okComm = !commSet || commSet.has(getCommTypeFilterValue(r));
        return okStatus && okType && okComm;
      };

      let matchedRowCount = 0;

      debugLog(
        `[DEBUG][MAP] ✅ 데이터 정제 시작 — ${allRowsForMap.length}건 처리 중...`
      );

      // 좌표 기준 그룹핑
      const uniqueGroupSet = new Set();
      for (const row of allRowsForMap) {
        const address = row?.address;
        const latN = parseFloat(row?.lat);
        const lngN = parseFloat(row?.lng);

        if (!address || !Number.isFinite(latN) || !Number.isFinite(lngN)) continue;
        
        const cleanAddr = address.trim().replace(/\s+/g, " ");
        const key = `${latN},${lngN}`;
        
        const uniqueKey = `${cleanAddr}_${row.meter_id}`;
        if (uniqueGroupSet.has(uniqueKey)) continue;
        uniqueGroupSet.add(uniqueKey);

        const passesFilters = rowPassesMapFilters(row);
        if (passesFilters) matchedRowCount += 1;

        if (!grouped[key]) {
          grouped[key] = {
            coords: { lat: latN, lng: lngN },
            list: [],
            hasFilterMatch: false,
          };
        }

        grouped[key].list.push(row);
        if (passesFilters) grouped[key].hasFilterMatch = true;
      }

      debugLog(
        `[DEBUG][MAP] ✅ 필터 조건 매칭 ${matchedRowCount}건 / 좌표 그룹 ${Object.keys(grouped).length}개`
      );

      let markerCount = 0;
      Object.keys(grouped).forEach((key) => {
        const { coords, list, hasFilterMatch } = grouped[key];

        // ✅ 필터에 맞는 계기번호가 1개도 없는 좌표 그룹은 숨김
        if (!hasFilterMatch) {
          return;
        }

        // ✅ 마커 개수 필터: 필터에 걸린 개수가 아니라 해당 좌표의 전체 계기 개수 기준
        if (useSizeFilter && list.length < threshold) {
          return;
        }
        
        const 진행 = list[0].status;
        
        // ✅ 이 좌표 그룹에 농사/농사용이 하나라도 있으면 true
        const hasFarming = list.some((r) => isFarmingContract(r?.contract_type));
        
        const color = getMarkerColor(진행, hasFarming);
        const kakaoCoord = new window.kakao.maps.LatLng(
          coords.lat,
          coords.lng
        );


        const markerEl = document.createElement("div");
        markerEl.style.cssText = `
          background:${color};
          border-radius:50%;
          width:21px;height:21px;
          color:white;font-size:11px;
          line-height:21px;text-align:center;
          box-shadow:0 0 5px rgba(0,0,0,0.4);
          cursor:pointer;
        `;
        markerEl.textContent = list.length;
        
        
        const overlay = new window.kakao.maps.CustomOverlay({
          position: kakaoCoord,
          content: markerEl,
          yAnchor: 1,
        });

        overlay.__lat = Number(coords.lat);
        overlay.__lng = Number(coords.lng);

        overlay.__key = key;
        overlay.__meterIds = list.map((r) => normalizeMeterId(r.meter_id));

        // ✅ 추가: 농사 포함 여부 저장(색 업데이트에도 필요)
        overlay.__hasFarming = hasFarming;


        overlayByKeyRef.current.set(key, overlay);
        for (const r of list) {
          meterToKeyRef.current.set(normalizeMeterId(r.meter_id), key);
        }

        overlay.setMap(map);
        markersRef.current.push(overlay);

        markerCount++;

        // 🔹 현재 지도 레벨 기준으로 라벨 표시 여부 결정
        const currentLevel = map.getLevel();
        const showLabel = showAddressLabels && currentLevel <= LABEL_SHOW_LEVEL;

        // 🔹 주소 라벨용 엘리먼트
        
        const labelEl = document.createElement("div");
        labelEl.style.cssText = `
          background: rgba(255,255,255,0.92);
          border-radius: 6px;
          padding: 3px 5px;
          border: 1px solid #ddd;
          font-size: 11px;
          white-space: nowrap;
          line-height: 1.25;
          transform: translateY(-4px);
        `;

        // ✅ 캐시된 건물명이 있으면 라벨에 같이 표시
        const fromRowB = String(list[0]?.building_name || "").trim();
        let cachedB = String(buildingNameCacheRef.current.get(key) || "").trim();

        // ✅ row에 건물명이 있으면 캐시에 저장(클릭 조회 없이 바로 표시)
        if (!cachedB && fromRowB) {
          cachedB = fromRowB;
          buildingNameCacheRef.current.set(key, cachedB);
        }
        
        setAddressLabelContent(labelEl, list[0], cachedB);


        // ✅ 라벨은 클릭/터치 이벤트를 막고, 아래 마커가 클릭되게 하기
        labelEl.style.pointerEvents = "none";


        const labelOverlay = new window.kakao.maps.CustomOverlay({
          position: kakaoCoord,
          content: labelEl,
          yAnchor: 1.7, // 마커 조금 위쪽에 표시
          zIndex: 5,
        });

        // 🔹 레벨 조건에 따라 처음 렌더 시 보이거나 숨기기
        labelOverlay.setMap(showLabel ? map : null);
        addressOverlaysRef.current.push(labelOverlay);

        // ✅ 나중에 건물명 조회되면 라벨을 갱신하기 위해 저장
        labelByKeyRef.current.set(key, { el: labelEl, overlay: labelOverlay });

        // 마커 클릭 시 팝업 + 상태 버튼
        const openPopup = async (e) => {
          e.stopPropagation();
          // ✅ users.data_file 배정값 확인 후 해당 마커에 속한 계기번호만 최신화
          // meters 조회에도 로그인 계정의 data_file 조건이 적용됩니다.
          try {
            await getVerifiedAssignedDataFile();
            await fetchLatestStatus(list.map((row) => row.meter_id));
          } catch (err) {
            debugError("[ERROR][POPUP] 할당 파일 확인 실패:", err.message);
            alert(`마커 상태를 조회할 수 없습니다: ${err.message}`);
            return;
          }

          // ✅ 계정별 개인정보 모드: 마커를 열 때 DB 최신 설정을 조회합니다.
          // 조회 실패 시에는 개인정보 표시를 제한하는 쪽으로 동작합니다.
          const { data: popupPrivacyRow, error: popupPrivacyError } = await supabase
            .from("users")
            .select("info,worker_type")
            .eq("id", currentUser?.id || "")
            .maybeSingle();
          if (AUTH_MAP_PREVIEW && !secureMapActiveRef.current) return;
          const popupPrivacyOn =
            !!popupPrivacyError ||
            !popupPrivacyRow ||
            String(popupPrivacyRow.info || "OFF").trim().toUpperCase() === "ON";
          // 표시 방식만 분기하고 기존 역할별 권한/상태 처리에는 손대지 않습니다.
          const isActivationPopup = String(
            popupPrivacyError || !popupPrivacyRow ? currentUser?.worker_type ?? "" : popupPrivacyRow.worker_type ?? ""
          ).trim() === "개통";

          const old = getActiveOverlay();
          if (old) old.setMap(null);

          const popupEl = document.createElement("div");
          // phone-support.js에서도 동일한 ON/OFF 설정을 사용합니다.
          popupEl.dataset.amimapInfo = popupPrivacyOn ? "ON" : "OFF";
          if (AUTH_MAP_PREVIEW) bindAuthenticatedPopup(popupEl, currentUser);
          popupEl.style.cssText = `
            position: relative;
            background:white;
            padding:10px;
            border:1px solid #ccc;
            border-radius:8px;
            width:230px;
            box-shadow:0 2px 8px rgba(0,0,0,0.2);
            font-size:12px;
            max-height:72dvh;
            overflow-y:auto;
            overscroll-behavior:contain;
          `;

          const popupScrollLists = [];

          // ✕ 닫기 버튼
          const closeBtn = document.createElement("button");
          closeBtn.textContent = "✕";
          closeBtn.style.cssText = `
            position:absolute;
            top:4px;
            right:4px;
            border:none;
            background:transparent;
            font-size:14px;
            cursor:pointer;
          `;
          closeBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const ov = getActiveOverlay();
            if (ov) {
              ov.setMap(null);
              setActiveOverlay(null);
              debugLog("[DEBUG][POPUP] ✕ 버튼 클릭 — 팝업 닫힘");
            }
          });
          popupEl.appendChild(closeBtn);

                    if (isMeterWorker && !isActivationPopup) {
            const uniqueListNos = Array.from(
              new Set(
                list
                  .map((g) => String(g?.list_no || "").trim())
                  .filter(Boolean)
              )
            );

            const listNoScroll = uniqueListNos.length > 0 ? createPopupScrollableRows() : null;
            if (listNoScroll) {
              popupEl.appendChild(listNoScroll.wrapper);
              popupScrollLists.push(listNoScroll);
            }

            if (uniqueListNos.length === 0) {
              const emptyDiv = document.createElement("div");
              emptyDiv.textContent = "-";
              emptyDiv.style.cssText = "padding:4px 0; font-weight:700;";
              popupEl.appendChild(emptyDiv);
            } else {
              uniqueListNos.forEach((listNo) => {
                const div = document.createElement("div");
                div.textContent = listNo;
                div.dataset.amimapListnoRow = "1";
                div.style.cssText = "padding:4px 0; font-weight:700;";
                listNoScroll.rows.appendChild(div);
              });
            }
          } else {
            const title = document.createElement("b");
            title.textContent = pickAddress(list[0]);

            popupEl.appendChild(title);

            // ✅ 인입주 정보는 마커 클릭 팝업 안에서만 2줄로 표시
            const digitalText = String(list[0]?.inipju_digital ?? "").trim();
            const inipjuText = String(list[0]?.inipju ?? "").trim();

            if (digitalText || inipjuText) {
              const inipjuBox = document.createElement("div");
              inipjuBox.style.cssText = `
                margin-top:6px;
                color:#1f2937;
                font-weight:800;
                line-height:1.45;
              `;

              const digitalLine = document.createElement("div");
              digitalLine.textContent = `인입주 전산화 : ${digitalText || "-"}`;

              const inipjuLine = document.createElement("div");
              inipjuLine.textContent = `인입주 : ${inipjuText || "-"}`;

              inipjuBox.appendChild(digitalLine);
              inipjuBox.appendChild(inipjuLine);
              popupEl.appendChild(inipjuBox);
            }

            popupEl.appendChild(document.createElement("br"));

            // ✅ 건물명 표시 줄
            const buildingLine = document.createElement("div");
            buildingLine.style.cssText = "margin-top:4px; color:#444; font-weight:800;";

            const fromRowB = String(list[0]?.building_name || "").trim();
            let cachedB = String(buildingNameCacheRef.current.get(key) || "").trim();

            // row에 건물명이 있으면 캐시에 저장
            if ((!cachedB || cachedB === "__NONE__") && fromRowB) {
              cachedB = fromRowB;
              buildingNameCacheRef.current.set(key, cachedB);
            }

            buildingLine.textContent =
              cachedB && cachedB !== "__NONE__" ? `🏢 ${cachedB}` : "";

            popupEl.appendChild(buildingLine);
            popupEl.appendChild(document.createElement("br"));

            // ✅ 여전히 없으면(coord2Address로 보조 조회) — 그리고 실패도 캐시해서 “매번 조회” 방지
            if (!cachedB || cachedB === "__NONE__") {
              (async () => {
                const bn = await fetchBuildingNameByCoords(Number(coords.lat), Number(coords.lng));

                if (!bn) {
                  buildingNameCacheRef.current.set(key, "__NONE__"); // ✅ 못찾음도 캐시
                  return;
                }

                buildingNameCacheRef.current.set(key, bn);
                buildingLine.textContent = `🏢 ${bn}`;

                const lbl = labelByKeyRef.current.get(key);
                if (lbl?.el) {
                  setAddressLabelContent(lbl.el, list[0], bn);
                }
              })();
            }

            // 하나의 마커에 포함된 모든 계기번호 (문자열로 정규화)
            const allIds = list.map((g) => String(g.meter_id || ""));

            // ✅ 계기번호 뒤 2자리 기준으로 중복 개수 계산
            const suffixCount = {};
            allIds.forEach((id) => {
              const suffix = id.slice(-2); // 맨 오른쪽 2자리
              if (!suffix) return;
              suffixCount[suffix] = (suffixCount[suffix] || 0) + 1;
            });

            // 중복 제거한 계기번호 목록
            const uniqueMeters = Array.from(new Set(allIds));
            const meterScroll = createPopupScrollableRows();
            popupEl.appendChild(meterScroll.wrapper);
            popupScrollLists.push(meterScroll);

            const meterEntries = isActivationPopup
              ? getActivationMeterEntries(uniqueMeters, list)
              : uniqueMeters.map((id) => ({ id, macHeading: null }));

            meterEntries.forEach(({ id, macHeading }) => {
              if (macHeading !== null) {
                const heading = document.createElement("div");
                heading.textContent = macHeading;
                heading.style.cssText = "font-weight:800;padding:6px 0 2px;overflow-wrap:anywhere;";
                if (macHeading !== "모뎀MAC 미입력") {
                  heading.style.cursor = "pointer";
                  heading.style.userSelect = "none";
                  heading.title = "클릭 시 모뎀MAC 복사";
                  heading.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    try {
                      if (navigator.clipboard?.writeText) {
                        await navigator.clipboard.writeText(macHeading);
                      } else {
                        const textarea = document.createElement("textarea");
                        textarea.value = macHeading;
                        textarea.style.position = "fixed";
                        textarea.style.top = "-9999px";
                        document.body.appendChild(textarea);
                        try {
                          textarea.focus();
                          textarea.select();
                          if (!document.execCommand("copy")) throw new Error("copy failed");
                        } finally {
                          document.body.removeChild(textarea);
                        }
                      }
                    } catch (err) {
                      debugWarn("[DEBUG][COPY] 모뎀MAC 복사 실패:", err);
                      alert("복사에 실패했습니다. 다시 시도해주세요.");
                    }
                  });
                }
                meterScroll.rows.appendChild(heading);
              }
              // 이 계기번호에 해당하는 행 하나 찾아서 통신방식/리스트번호 가져오기
              const row =
                list.find((g) => String(g.meter_id || "") === id) || {};

              const type = getMeterType(id);

              const listNo = isActivationPopup
                ? (row.ms_role === "M" || row.ms_role === "S" ? row.ms_role : "-")
                : row.list_no || "";
              const commType = row.comm_type || "";

              const div = document.createElement("div");
              div.dataset.amimapMeterRow = "1";
              // ✅ 원하는 출력 형식: 리스트번호 | 통신방식 | 계기번호 | 계기타입
              const displayMeterId = popupPrivacyOn ? maskPopupMeterId(id) : id;
              div.textContent = `${listNo} | ${commType} | ${displayMeterId} | ${type}`;

              // 기본 스타일
              div.style.padding = "2px 0";
              div.style.cursor = "pointer";
              div.style.userSelect = "none";
              div.title = popupPrivacyOn
                ? "클릭 시 전체 계기번호 복사"
                : "클릭 시 계기번호 복사";
              div.dataset.selected = "0";

              const applySelectedStyle = (on) => {
                div.style.backgroundColor = on ? "#fff3bf" : "transparent"; // 옅은 노랑
                div.style.borderRadius = on ? "6px" : "0px";
                div.style.padding = on ? "2px 4px" : "2px 0";
              };

              // ✅ 동일 마커 내 "오른쪽 2자리"가 중복이면 글자색 빨강
              const suffix = normalizeMeterId(id).slice(-2);
              if (suffix && suffixCount[suffix] > 1) {
                div.style.color = "red";
              }

              applySelectedStyle(false);

              div.addEventListener("click", (e) => {
                e.stopPropagation();

                // ✅ 1) 토글
                const nextOn = div.dataset.selected !== "1";
                div.dataset.selected = nextOn ? "1" : "0";
                applySelectedStyle(nextOn);

                // ✅ 2) 복사
                const meterIdToCopy = id;

                if (navigator.clipboard && navigator.clipboard.writeText) {
                  navigator.clipboard.writeText(meterIdToCopy).catch((err) => {
                    debugWarn("[DEBUG][COPY] 실패:", err);
                    alert("복사에 실패했습니다. 다시 시도해주세요.");
                  });
                } else {
                  const textarea = document.createElement("textarea");
                  textarea.value = meterIdToCopy;
                  textarea.style.position = "fixed";
                  textarea.style.top = "-9999px";
                  document.body.appendChild(textarea);
                  textarea.focus();
                  textarea.select();
                  try {
                    document.execCommand("copy");
                  } catch (err) {
                    alert("복사에 실패했습니다. 직접 복사해주세요.");
                  }
                  document.body.removeChild(textarea);
                }
              });

              meterScroll.rows.appendChild(div);
            });
          }

          popupEl.appendChild(document.createElement("hr"));

         const popupButtons = isMeterWorker
           ? ["교체", "불가", "미방문", "가기"]
           : ["완료", "불가", "미방문", "가기"];

         popupButtons.forEach((text) => {
           const btn = document.createElement("button");
           btn.textContent = text;
           btn.style.margin = "4px";

           btn.addEventListener("click", async (e) => {
             e.stopPropagation();

    if (text === "가기") {
      const destLabel = pickAddress(list[0]) || "목적지";
      const destLat = Number(coords.lat);
      const destLng = Number(coords.lng);

      startNavigation(destLabel, destLat, destLng);
      return;
    }

    const nextStatus =
      isMeterWorker && text === "교체"
        ? "교체"
        : text;

    await updateStatus(list.map((g) => g.meter_id), nextStatus, coords);
    await loadOtherUserLocations();
  });

  popupEl.appendChild(btn); // ✅ 이거 빠지면 버튼이 안 뜸
});




          const popupOverlay = new window.kakao.maps.CustomOverlay({
            position: kakaoCoord,
            content: popupEl,
            yAnchor: 1.1, // 마커 바로 위에 가깝게 위치
            zIndex: 10000,
          });
          popupOverlay.setMap(map);
          setActiveOverlay(popupOverlay);
          requestAnimationFrame(() => popupScrollLists.forEach(({ refresh }) => refresh()));
        };

        markerEl.addEventListener("pointerdown", openPopup);
      });

      debugLog(`[DEBUG][MAP] ✅ 마커 ${markerCount}개 렌더링 완료`);
    } catch (e) {
      debugError("[ERROR][MAP] 마커 렌더링 실패:", e);
    }
  };

  // ✅ (추가) 디바운스 요청이 항상 최신 renderMarkers를 부르게 연결
  useEffect(() => {
    renderMarkersRefFn.current = renderMarkers;
  });

    const clearCustomMarkerObjects = () => {
    customMarkerObjsRef.current.forEach((o) => {
      try { o.marker?.setMap(null); } catch {}
      try { o.label?.setMap(null); } catch {}
    });
    customMarkerObjsRef.current = [];
  };

  const renderCustomMarkers = () => {
    if (!map || !window.kakao?.maps) return;

    clearCustomMarkerObjects();

    customMarkers.forEach((m, index) => {
      const lat = Number(m?.lat);
      const lng = Number(m?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const text = String(m?.text ?? "").trim();
      const coord = new window.kakao.maps.LatLng(lat, lng);

      const marker = new window.kakao.maps.Marker({
        position: coord,
        draggable: false,
      });
      marker.setMap(map);

      // ✅ 임의마커마다 독립 라벨 DOM/Overlay를 생성해서 모든 마커 위에 메모가 보이도록 유지
      const labelEl = document.createElement("div");
      labelEl.style.cssText = `
        background: rgba(255,255,255,0.95);
        border: 1px solid #ddd;
        border-radius: 8px;
        padding: 4px 6px;
        font-size: 12px;
        box-shadow: 0 2px 6px rgba(0,0,0,0.15);
        white-space: nowrap;
        transform: translateY(-6px);
        pointer-events: none;
      `;
      labelEl.textContent = text;

      const label = new window.kakao.maps.CustomOverlay({
        position: coord,
        content: labelEl,
        xAnchor: 0.5,
        yAnchor: 1.9,
        zIndex: 999998 + index,
      });

      if (text) label.setMap(map);

      // ✅ marker click 편집 등록(label 포함)
      window.kakao.maps.event.addListener(marker, "click", () => {
        openCustomMarkerEditor({ id: m.id, marker, label });
      });

      // ✅ 편집 중인 임의 마커를 드래그로 옮겼을 때 좌표 임시 저장 + 편집창/라벨 위치 갱신
      window.kakao.maps.event.addListener(marker, "dragend", () => {
        if (editingCustomIdRef.current !== m.id) return;

        const p = marker.getPosition();
        const lat = p.getLat();
        const lng = p.getLng();

        const draft = customEditDraftRef.current || {};
        customEditDraftRef.current = { ...draft, lat, lng };

        // 편집 오버레이 따라가기
        if (customEditOverlayRef.current) {
          try { customEditOverlayRef.current.setPosition(p); } catch {}
        }

        // 라벨도 따라가기(보이는 경우)
        if (label) {
          try { label.setPosition(p); } catch {}
        }
      });

      customMarkerObjsRef.current.push({ id: m.id, marker, label, labelEl });
    });
  };

  // ✅ customMarkers 바뀔 때마다 지도에 반영
  useEffect(() => {
    if (!map) return;
    renderCustomMarkers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, customMarkers]);

  // ✅ 지도 준비되면 1회 임의 마커 로드(같은 엑셀 사용자끼리 공유)
useEffect(() => {
  if (!map) return;
  if (!hasUsableDataFile(currentUser?.data_file)) return;
  fetchCustomMarkersFromDB(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [map, currentUser?.data_file]);


  const closeCustomInputOverlay = () => {
    if (customInputOverlayRef.current) {
      try { customInputOverlayRef.current.setMap(null); } catch {}
      customInputOverlayRef.current = null;
    }
  };

  const closeCustomEditOverlay = () => {
  if (customEditOverlayRef.current) {
    try { customEditOverlayRef.current.setMap(null); } catch {}
    customEditOverlayRef.current = null;
  }
  editingCustomIdRef.current = null;
  customEditDraftRef.current = null;
};

const openCustomMarkerEditor = (markerObj) => {
  if (!map || !window.kakao?.maps) return;

  closeCustomEditOverlay();

  const { id, marker, label } = markerObj || {};
  const current = customMarkers.find((m) => m.id === id);
  if (!current || !marker) return;

  editingCustomIdRef.current = id;
  customEditDraftRef.current = { ...current }; // lat/lng/text 임시 저장

  const pos = marker.getPosition();

  const box = document.createElement("div");
  box.style.cssText = `
    background: white;
    border: 1px solid #ccc;
    border-radius: 12px;
    padding: 10px;
    width: ${isMobile ? "260px" : "230px"};
    box-shadow: 0 2px 12px rgba(0,0,0,0.22);
    font-size: ${isMobile ? "13px" : "12px"};
  `;

  const title = document.createElement("div");
  title.textContent = "임의 마커 편집";
  title.style.cssText = "font-weight:800; margin-bottom:8px;";
  box.appendChild(title);

  const input = document.createElement("input");
  input.type = "text";
  input.value = current.text || "";
  input.placeholder = "텍스트(비우면 라벨 숨김)";
  input.style.cssText = `
    width: 100%;
    padding: 10px 10px;
    border-radius: 10px;
    border: 1px solid #ddd;
    outline: none;
    box-sizing: border-box;
    font-size: ${isMobile ? "14px" : "13px"};
  `;
  box.appendChild(input);

  const hint = document.createElement("div");
  hint.style.cssText = "margin-top:6px; color:#666; line-height:1.3;";
  hint.textContent = "‘위치 이동’ 누른 뒤 드래그 → ‘저장’";
  box.appendChild(hint);

  const row = document.createElement("div");
  row.style.cssText = "display:flex; gap:8px; margin-top:10px;";

  const btnStyle = `
    flex:1;
    padding: ${isMobile ? "12px 10px" : "10px 10px"};
    border-radius: 10px;
    border: none;
    font-weight: 800;
    cursor: pointer;
  `;

  let moving = false;

  const moveBtn = document.createElement("button");
  moveBtn.textContent = "위치 이동";
  moveBtn.style.cssText = btnStyle + "background:#222; color:#fff;";
  moveBtn.onclick = (e) => {
    e.stopPropagation();
    moving = !moving;
    try { marker.setDraggable(moving); } catch {}
    moveBtn.textContent = moving ? "이동 중..." : "위치 이동";
    moveBtn.style.opacity = moving ? "0.8" : "1";
  };

  const saveBtn = document.createElement("button");
  saveBtn.textContent = "저장";
  saveBtn.style.cssText = btnStyle + "background:#007bff; color:white;";
  saveBtn.onclick = (e) => {
    e.stopPropagation();

    const draft = customEditDraftRef.current || current;
    const nextText = (input.value || "").trim();
    
    const nextObj = { id, lat: draft.lat, lng: draft.lng, text: nextText };

    // ✅ 화면 즉시 반영
    const applyEdit = () => setCustomMarkers((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, text: nextText, lat: draft.lat, lng: draft.lng }: m
              )
                    );
    if (!AUTH_MAP_PREVIEW) applyEdit();

    // ✅ DB 반영(실시간 X) + 필요 시 강제 최신화
    (async () => {
      try {
        await upsertCustomMarkerToDB(nextObj);
        if (AUTH_MAP_PREVIEW && secureMapActiveRef.current) applyEdit();
        await fetchCustomMarkersFromDB(true);
      } catch (err) {
        debugError("[ERROR][CUSTOM] update:", err.message);
        if (AUTH_MAP_PREVIEW) {
          // Restore the displayed position after a rejected drag/save.
          try { const pos = new window.kakao.maps.LatLng(current.lat, current.lng); marker.setPosition(pos); label?.setPosition(pos); } catch {}
          alert("임의 마커 수정 실패");
        }
      }
    })();

    // 드래그 종료
    try { marker.setDraggable(false); } catch {}

    closeCustomEditOverlay();
  };


  row.appendChild(moveBtn);
  row.appendChild(saveBtn);
  box.appendChild(row);

  const row2 = document.createElement("div");
  row2.style.cssText = "display:flex; gap:8px; margin-top:8px;";

  const delBtn = document.createElement("button");
  delBtn.textContent = "삭제";
  delBtn.style.cssText = btnStyle + "background:#dc3545; color:white;";
  delBtn.onclick = (e) => {
  e.stopPropagation();

  const targetId = id;

  closeCustomEditOverlay();

  // ✅ 화면 즉시 제거
  const applyDelete = () => setCustomMarkers((prev) => prev.filter((m) => m.id !== targetId));
  if (!AUTH_MAP_PREVIEW) applyDelete();

  // ✅ DB 삭제 + 필요 시 강제 최신화
  (async () => {
    try {
      await deleteCustomMarkerFromDB(targetId);
      if (AUTH_MAP_PREVIEW && secureMapActiveRef.current) applyDelete();
      await fetchCustomMarkersFromDB(true);
    } catch (err) {
      debugError("[ERROR][CUSTOM] delete:", err.message);
      if (AUTH_MAP_PREVIEW) alert("임의 마커 삭제 실패");
    }
  })();
};


  const closeBtn = document.createElement("button");
  closeBtn.textContent = "닫기";
  closeBtn.style.cssText = btnStyle + "background:#f1f3f5; color:#222; border:1px solid #ddd;";
  closeBtn.onclick = (e) => {
    e.stopPropagation();
    try { marker.setDraggable(false); } catch {}
    closeCustomEditOverlay();
  };

  row2.appendChild(delBtn);
  row2.appendChild(closeBtn);
  box.appendChild(row2);

  const ov = new window.kakao.maps.CustomOverlay({
    position: pos,
    content: box,
    yAnchor: 1.35,
    zIndex: 999999,
  });
  ov.setMap(map);
  customEditOverlayRef.current = ov;

  setTimeout(() => input.focus(), 0);
};

  // ✅ (변경) onDelete 파라미터 추가 + 삭제 버튼 추가
const openCustomTextEditor = (position, onSave, initialText = "", onDelete = null) => {
  closeCustomInputOverlay();

  const box = document.createElement("div");
  box.style.cssText = `
    background: white;
    border: 1px solid #ccc;
    border-radius: 10px;
    padding: 8px;
    width: 220px;
    box-shadow: 0 2px 10px rgba(0,0,0,0.2);
    font-size: 12px;
  `;

  const title = document.createElement("div");
  title.textContent = "메모 입력";
  title.style.cssText = "font-weight:700; margin-bottom:6px;";
  box.appendChild(title);

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "예: 누수 의심, 재방문 필요...";
  input.value = initialText || "";
  input.style.cssText = `
    width: 100%;
    padding: 7px 8px;
    border-radius: 8px;
    border: 1px solid #ddd;
    outline: none;
    box-sizing: border-box;
  `;
  box.appendChild(input);

  const btnRow = document.createElement("div");
  btnRow.style.cssText =
    "display:flex; gap:6px; margin-top:8px; justify-content:flex-end;";

  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "취소";
  cancelBtn.style.cssText = `
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid #ddd;
    background: #fff;
    cursor: pointer;
  `;
  cancelBtn.onclick = (e) => {
    e.stopPropagation();
    closeCustomInputOverlay();
  };

  // ✅ 추가: 삭제 버튼
  const deleteBtn = document.createElement("button");
  deleteBtn.textContent = "삭제";
  deleteBtn.style.cssText = `
    padding: 6px 10px;
    border-radius: 8px;
    border: none;
    background: #dc3545;
    color: white;
    cursor: pointer;
    font-weight: 700;
  `;
  deleteBtn.onclick = (e) => {
    e.stopPropagation();
    // onDelete가 있으면 그걸 실행, 없으면 기본으로 입력창만 닫기
    if (typeof onDelete === "function") onDelete();
    closeCustomInputOverlay();
  };

  const saveBtn = document.createElement("button");
  saveBtn.textContent = "저장";
  saveBtn.style.cssText = `
    padding: 6px 10px;
    border-radius: 8px;
    border: none;
    background: #007bff;
    color: white;
    cursor: pointer;
    font-weight: 700;
  `;
  saveBtn.onclick = (e) => {
    e.stopPropagation();
    const text = (input.value || "").trim();
    onSave(text);
    closeCustomInputOverlay();
  };

  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(deleteBtn); // ✅ 여기 추가됨
  btnRow.appendChild(saveBtn);
  box.appendChild(btnRow);

  const ov = new window.kakao.maps.CustomOverlay({
    position,
    content: box,
    yAnchor: 1.35,
    zIndex: 999999,
  });
  ov.setMap(map);
  customInputOverlayRef.current = ov;

  setTimeout(() => input.focus(), 0);
};



  const cleanupDraftMarker = () => {
    if (draftMarkerRef.current) {
      try { draftMarkerRef.current.setMap(null); } catch {}
      draftMarkerRef.current = null;
    }
    closeCustomInputOverlay();
  };

  // 지도 또는 엑셀 데이터가 준비되면 최초 마커를 반드시 그립니다.
  // 좌표 캐시 매칭이 나중에 완료되면 layoutVersion 변경으로 다시 그립니다.
  useEffect(() => {
    if (!map || !window.kakao?.maps || data.length === 0) return;
    requestFullRender.current();
  }, [map, layoutVersion, data.length, currentUser?.data_file]);


  // 🔹 줌 레벨에 따라 주소 라벨 토글
  useEffect(() => {
    if (!map || typeof window.kakao === "undefined") return;

    const handler = () => {
      const level = map.getLevel();
      const show = showAddressLabels && level <= LABEL_SHOW_LEVEL;

      addressOverlaysRef.current.forEach((ov) => {
        ov.setMap(show ? map : null);
      });
    };

    window.kakao.maps.event.addListener(map, "zoom_changed", handler);

    // cleanup
    return () => {
      window.kakao.maps.event.removeListener(map, "zoom_changed", handler);
    };
  }, [map, showAddressLabels]);

  // ➕ 추가 모드: 지도 클릭 → 임시 마커 생성(드래그 가능), 마커 다시 클릭 → 고정 + 텍스트 입력
useEffect(() => {
  if (!map || !window.kakao?.maps) return;

  const onMapClick = (mouseEvent) => {
    if (!isAddMarkerMode) return;

    // 이미 임시 마커가 있으면(드래그 중이면) 지도 클릭은 무시
    if (draftMarkerRef.current) return;

    const pos = mouseEvent.latLng;

    const marker = new window.kakao.maps.Marker({
      position: pos,
      draggable: true,
    });
    marker.setMap(map);

    draftMarkerRef.current = marker;

    // “마커를 한번 더 누르면” → 고정 + 텍스트 입력
    window.kakao.maps.event.addListener(marker, "click", () => {
      const fixedPos = marker.getPosition();
      marker.setDraggable(false);

      openCustomTextEditor(
        fixedPos,
        (text) => {
          const lat = fixedPos.getLat();
          const lng = fixedPos.getLng();

          const id = genUUID();
          const markerObj = { id, lat, lng, text };

          // ✅ 화면 즉시 반영
          if (!AUTH_MAP_PREVIEW) setCustomMarkers((prev) => [...prev, markerObj]);

          (async () => {
            try {
              await upsertCustomMarkerToDB(markerObj);
              if (AUTH_MAP_PREVIEW && secureMapActiveRef.current) setCustomMarkers((prev) => [...prev, markerObj]);
              await fetchCustomMarkersFromDB(true);
            } catch (e) {
              debugError("[ERROR][CUSTOM] insert:", e.message);
              if (AUTH_MAP_PREVIEW) alert("임의 마커 저장 실패");
            } finally {
              cleanupDraftMarker(); // ✅ 임시 마커 제거
            }
          })();
        },
        "", // initialText
        () => cleanupDraftMarker() // ✅ 삭제 누르면 임시 마커 제거
      );
    });
  };

  window.kakao.maps.event.addListener(map, "click", onMapClick);

  return () => {
    window.kakao.maps.event.removeListener(map, "click", onMapClick);
  };
}, [map, isAddMarkerMode]); // 기존 유지


    // ✅ 미좌표(좌표 없는) 항목 상태 변경 전용: "완료/불가"만 처리
  // Require acknowledgment for every requested meter in either auth mode.
  const confirmSavedMeters = (rows, payload) => {
    if(!Array.isArray(rows)||rows.length!==payload.length)throw Error("저장 확인 실패");
    const expected=payload.map(r=>normalizeMeterId(r.meter_id)).sort();
    const received=rows.map(r=>normalizeMeterId(r?.meter_id)).sort();
    if(expected.some((id,i)=>!id||id!==received[i]))throw Error("저장 확인 실패");
  };
  const statusSaveErrorMessage = (error) => error?.code === "23505"
    ? "작업 상태 저장 실패: 기존 계기 데이터와 충돌했습니다. 관리자에게 문의해주세요."
    : "작업 상태 저장을 확인하지 못했습니다. 통신 상태 확인 후 다시 시도해주세요.";
  const updateStatusNoCoord = async (meterId, newStatus) => {
    try {
      if (!currentUser?.data_file) return;

      const normId = normalizeMeterId(meterId);
      const row =
        dataRef.current.find((d) => normalizeMeterId(d.meter_id) === normId) || {};

      const payload = {
        data_file: currentUser.data_file,
        meter_id: normId,
        address: row.address || "",
        status: newStatus,
        user_id: currentUser.id,
        lat: null,
        lng: null,
        updated_at: new Date().toISOString(),
      };

      const assignedFile=await getVerifiedAssignedDataFile();
      if(!normId||!row.meter_id||assignedFile!==payload.data_file)throw Error("할당 파일 또는 계기 정보 변경");
      const savedRows=await mapWorkRouting.saveStatus(assignedFile, [payload], newStatus, true);
      confirmSavedMeters(savedRows,[payload]);
      if (AUTH_MAP_PREVIEW && !secureMapActiveRef.current) return;

      // ✅ 화면 즉시 반영
      setData((prev) =>
        prev.map((r) =>
          normalizeMeterId(r.meter_id) === normId ? { ...r, status: newStatus } : r
        )
      );
    } catch (e) {
      debugError("[ERROR][NOCOORD STATUS] 저장 실패:", e.message);
      alert(statusSaveErrorMessage(e));
    }
  };

  /** 상태 업데이트 (버튼 클릭 시만 DB 업로드, 상태 흐름: 미방문 > 교체 > 완료 | 불가) **/
  const updateStatus = async (meterIds, newStatus, coords) => {
    try {
      // users.data_file과 일치하는 로그인 세션에서만 해당 파일의 계기를 갱신합니다.
      const assignedFile = await getVerifiedAssignedDataFile();
      const allowedIds = new Set(dataRef.current.map((row) => normalizeMeterId(row.meter_id)));
      if (meterIds.some((id) => !allowedIds.has(normalizeMeterId(id)))) {
        throw new Error("할당된 엑셀 파일에 없는 계기번호는 수정할 수 없습니다.");
      }
      debugLog(
        "[DEBUG][STATUS] 🛠️ 상태 업데이트 시도:",
        meterIds,
        "→",
        newStatus
      );

      const payload = meterIds.map((id) => {
        const normId = normalizeMeterId(id);
        const row =
          data.find(
            (d) => normalizeMeterId(d.meter_id) === normId
          ) || {};
        return {
          data_file: assignedFile,
          meter_id: normId,
          address: row.address || "",
          status: newStatus,
          user_id: currentUser.id,
          lat: parseFloat(coords.lat),
          lng: parseFloat(coords.lng),
          updated_at: new Date().toISOString(),
        };
      });

      const savedRows=await mapWorkRouting.saveStatus(assignedFile, payload, newStatus, false);
      confirmSavedMeters(savedRows,payload);
      if (AUTH_MAP_PREVIEW && !secureMapActiveRef.current) return;

      // user_last_locations는 meters에서 최근 작업 위치를 계산하는 읽기 전용 VIEW입니다.
      // 위 meters UPSERT가 완료되면 관리자 위치 조회에도 자동 반영되므로
      // VIEW에 중복 UPSERT하지 않습니다 (PostgreSQL 55000 방지).

debugLog("[DEBUG][STATUS] ✅ DB 업데이트 완료:", payload);

// ✅ 화면 즉시 반영(낙관적 업데이트)
const idSet = new Set(meterIds.map(normalizeMeterId));
setData((prev) =>
  prev.map((r) =>
    idSet.has(normalizeMeterId(r.meter_id))
      ? { ...r, status: newStatus }
      : r
  )
);

// ✅ 최신 상태는 "방금 업데이트한 계기들만" 반영 (1번만)
await fetchLatestStatus(payload.map((p) => p.meter_id));

// ✅ 전체 재렌더 대신 "이번에 바꾼 meterIds가 속한 마커"만 색상 업데이트
const tmpLatest = new Map(
  payload.map((p) => [p.meter_id, { status: newStatus }])
);
updateMarkerColorsByMeterIds(payload.map((p) => p.meter_id), tmpLatest);


// ✅ 선택: 보통은 제거 추천 (data 변경으로 렌더가 다시 일어나는 편)
// setTimeout(() => renderMarkers(), 0);

const overlay = getActiveOverlay();
if (overlay) {
  overlay.setMap(null);
  setActiveOverlay(null);
}

debugLog("[DEBUG][STATUS] 🔁 전체 지도 최신화 완료");

    } catch (e) {
      debugError("[ERROR][STATUS] 저장 실패:", e.message);
      alert(statusSaveErrorMessage(e));
    }
  };

/** ✅ 다른 사용자 마지막 위치 불러오기
 *  - 관리자(isAdmin): users.worker_type 이 입력된 일반사용자의 "마지막 위치"만 표시
 *  - data_file 이 EMPTY/공백이어도 worker_type 이 있으면 표시
 *  - (user_last_locations에 data_file별로 행이 여러개 있을 수 있으니 user_id별 최신 1개로 압축)
 */

  const loadOtherUserLocations = async () => {
  if (!map) return;
  if (!isAdmin) return;

  otherUserOverlays.current.forEach((ov) => ov.setMap(null));
  otherUserOverlays.current = [];

  let locationResult;
  if (AUTH_MAP_PREVIEW) {
    try {
      await verifiedActiveMapProfile(getWorkPreviewClient(),currentUser);
      locationResult=await mapWorkRouting.adminLocations();
      await verifiedActiveMapProfile(getWorkPreviewClient(),currentUser);
      if (!secureMapActiveRef.current) return;
    } catch (error) {
      debugError("[ADMIN][LOCATIONS] 조회 실패:",error.message);
      return;
    }
  } else locationResult = await mapWorkRouting.adminLocations();
  if (!locationResult) return;
  const {rows,allowedUserIds,workerTypeByUser}=locationResult;

  debugLog("[DEBUG][OTHERS] fetched rows:", rows?.length || 0);

  const latestByUser = new Map();
  for (const loc of rows || []) {
    const uid = String(loc?.user_id ?? "").trim();
    const lat = Number(loc?.lat);
    const lng = Number(loc?.lng);

    if (!uid) continue;
    if (!allowedUserIds.has(uid)) continue; // ✅ worker_type 이 입력된 일반사용자만 표시
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    if (!latestByUser.has(uid)) {
      latestByUser.set(uid, {
        ...loc,
        lat,
        lng,
        worker_type: workerTypeByUser.get(uid) || "",
      });
    }
  }

  for (const loc of latestByUser.values()) {
    const coord = new window.kakao.maps.LatLng(loc.lat, loc.lng);

    const markerEl = document.createElement("div");
    markerEl.style.cssText = `
      background:purple;
      border-radius:8px;
      padding:4px 7px;
      color:white;
      font-weight:bold;
      font-size:11px;
      box-shadow:0 0 6px rgba(0,0,0,0.4);
      text-shadow:0 0 3px black;
      cursor:pointer;
    `;

    markerEl.textContent = loc.user_id;
    markerEl.title = [
      loc.worker_type ? `역할: ${loc.worker_type}` : "",
      loc.data_file ? `파일: ${loc.data_file}` : "",
    ].filter(Boolean).join(" · ");

    markerEl.addEventListener("click", (e) => {
      e.stopPropagation();

      const destLabel = loc.address || loc.user_id || "목적지";
      const destLat = Number(loc.lat);
      const destLng = Number(loc.lng);

      startNavigation(destLabel, destLat, destLng);
    });


    const overlay = new window.kakao.maps.CustomOverlay({
      position: coord,
      content: markerEl,
      yAnchor: 2.5,
    });

    overlay.setMap(map);
    otherUserOverlays.current.push(overlay);
  }
};


  // ✅ 관리자면 지도 준비된 뒤 다른 유저 위치 1회 로드
useEffect(() => {
  if (!map) return;
  if (!isAdmin) return;
  loadOtherUserLocations();
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [map, isAdmin]);


  /** 🔴 내 위치 실시간 추적 (진행방향 화살표, 나만 보임) **/
  useEffect(() => {
    if (!map || !currentUser) return;

    if (!navigator.geolocation) {
      debugWarn("[DEBUG][GEO] ⚠️ 이 브라우저는 Geolocation 을 지원하지 않음");
      return;
    }

    let first = true;

    const success = (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const locPosition = new window.kakao.maps.LatLng(lat, lng);

      // 첫 위치 잡을 때만 화면 중앙으로 이동
      if (first) {
        map.setCenter(locPosition);
        first = false;
      }

      // ✅ heading(기기 제공) 우선 사용, 없으면 이전 위치로 계산
      let heading = Number.isFinite(pos.coords.heading) ? pos.coords.heading : null;

      const prev = myLastPosRef.current;
      if (heading == null && prev) {
        // 너무 작은 이동은 노이즈가 많아서 방향 유지
        const moved = distanceInMeters(prev.lat, prev.lng, lat, lng);
        if (moved > 2) heading = calcBearing(prev.lat, prev.lng, lat, lng);
      }

      if (heading == null) heading = myLastHeadingRef.current;
      if (heading != null) myLastHeadingRef.current = heading;

      myLastPosRef.current = { lat, lng };

      // 이미 내 위치 오버레이가 있으면 위치만 옮기고, 방향만 갱신
      if (myLocationOverlayRef.current) {
        myLocationOverlayRef.current.setPosition(locPosition);
        if (myLocationArrowElRef.current && heading != null) {
          myLocationArrowElRef.current.style.transform = `rotate(${heading}deg)`;
        }
        return;
      }

      // 🧭 화살표 엘리먼트 생성 (CSS 삼각형)
      const wrapper = document.createElement("div");
      wrapper.style.cssText = `
        width: 28px;
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        pointer-events: none;
      `;

      const arrow = document.createElement("div");
      arrow.style.cssText = `
        width: 0;
        height: 0;
        border-left: 7px solid transparent;
        border-right: 7px solid transparent;
        border-bottom: 14px solid red; /* 기본은 북쪽(위) 방향 */
        filter: drop-shadow(0 0 3px rgba(0,0,0,0.35));
        transform-origin: 50% 60%;
      `;

      if (heading != null) arrow.style.transform = `rotate(${heading}deg)`;

      wrapper.appendChild(arrow);
      myLocationArrowElRef.current = arrow;

      const overlay = new window.kakao.maps.CustomOverlay({
        position: locPosition,
        content: wrapper,
        yAnchor: 0.5,
        xAnchor: 0.5,
        zIndex: 99999,
      });

      overlay.setMap(map);
      myLocationOverlayRef.current = overlay;
    };

    const error = (err) => {
      debugWarn("[DEBUG][GEO] ⚠️ 위치 추적 실패:", err?.message);
    };

    const watchId = navigator.geolocation.watchPosition(success, error, {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 10000,
    });
    myLocationWatchIdRef.current = watchId;

    return () => {
      if (myLocationWatchIdRef.current != null) {
        navigator.geolocation.clearWatch(myLocationWatchIdRef.current);
        myLocationWatchIdRef.current = null;
      }
      if (myLocationOverlayRef.current) {
        myLocationOverlayRef.current.setMap(null);
        myLocationOverlayRef.current = null;
      }
      myLocationArrowElRef.current = null;
      myLastPosRef.current = null;
      myLastHeadingRef.current = null;
    };
  }, [map, currentUser]);


  const openAdminPage = () => {
    setMap(null);
    setScreen("admin");
  };

  const backToMapPage = () => {
    setMap(null);
    setScreen("map");
  };

  if (screen === "admin" && isAdmin) {
    return (
      <AdminPage
        currentUser={currentUser}
        onBack={backToMapPage}
      />
    );
  }

  if (AUTH_PREVIEW && !AUTH_MAP_PREVIEW && previewUser) return <AuthPreviewPanel onExit={() => setPreviewUser(null)} />;

  /** 로그인 UI **/
  if (!loggedIn)
    return (
      <div
        style={{
          height: "100vh",
          width: "100vw",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background:
            "linear-gradient(135deg, #2c3e50 0%, #4ca1af 50%, #2c3e50 100%)",
          fontFamily:
            "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        }}
      >
        <div
          style={{
            width: "320px",
            padding: "28px 26px 24px",
            borderRadius: "16px",
            background: "rgba(255,255,255,0.96)",
            boxShadow: "0 14px 45px rgba(0,0,0,0.25)",
            border: "1px solid rgba(255,255,255,0.7)",
            backdropFilter: "blur(10px)",
          }}
        >
          <div style={{ marginBottom: "18px", textAlign: "center" }}>
            <div
              style={{
                fontSize: "22px",
                fontWeight: 700,
                color: "#222",
                marginBottom: "6px",
              }}
            >
              계량기 지도 로그인
            </div>
            <div
              style={{
                fontSize: "12px",
                color: "#777",
              }}
            >
              {AUTH_PREVIEW && !LEGACY_ID_PREVIEW ? "신규 인증 테스트: 이메일과 비밀번호를 입력해주세요" : "아이디와 비밀번호를 입력해주세요"}
            </div>
          </div>

          {LOGIN_GATE_PREVIEW && loginGate ? <LoginGatePreview key={loginGate} state={loginGate} client={getWorkPreviewClient()} busy={previewBusy} onContinue={continueLoginGate} onCancel={handleLogout}/> : <form onSubmit={handleLogin}>
            <div style={{ marginBottom: "10px" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#444",
                  marginBottom: "4px",
                }}
              >
                아이디
              </label>
              <input
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="아이디를 입력하세요"
                style={{
                  width: "100%",
                  padding: "9px 10px",
                  borderRadius: "8px",
                  border: "1px solid #d0d7de",
                  fontSize: "13px",
                  outline: "none",
                  boxSizing: "border-box",
                }}
                onFocus={(e) => (e.target.style.borderColor = "#4a90e2")}
                onBlur={(e) => (e.target.style.borderColor = "#d0d7de")}
              />
            </div>

            <div style={{ marginBottom: "14px" }}>
              <label
                style={{
                  display: "block",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#444",
                  marginBottom: "4px",
                }}
              >
                비밀번호
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="비밀번호를 입력하세요"
                style={{
                  width: "100%",
                  padding: "9px 10px",
                  borderRadius: "8px",
                  border: "1px solid #d0d7de",
                  fontSize: "13px",
                  outline: "none",
                  boxSizing: "border-box",
                }}
                onFocus={(e) => (e.target.style.borderColor = "#4a90e2")}
                onBlur={(e) => (e.target.style.borderColor = "#d0d7de")}
              />
            </div>

            <button
              type="submit"
              disabled={AUTH_PREVIEW && previewBusy}
              aria-busy={AUTH_PREVIEW && previewBusy}
              style={{
                width: "100%",
                marginTop: "4px",
                padding: "10px 0",
                borderRadius: "999px",
                border: "none",
                background:
                  "linear-gradient(135deg, #4a90e2 0%, #007bff 100%)",
                color: "white",
                fontWeight: 700,
                fontSize: "14px",
                cursor: "pointer",
                boxShadow: "0 6px 15px rgba(0,123,255,0.35)",
              }}
            >
              로그인
            </button>
          </form>}
        </div>
      </div>
    );

  /** 지도 UI **/
  return (
    
    <div style={{ width: "100%", height: "100vh", position: "relative" }}>

      {/* 🔎 검색 패널(버튼 눌렀을 때만 표시) */}
{searchPanelOpen && (
  <div
    style={{
      position: "fixed",
      inset: 0,
      zIndex: 1000000,
      background: "rgba(0,0,0,0.25)",
      display: "flex",
      justifyContent: "center",
      alignItems: "flex-start",
      paddingTop: 12,
    }}
    onClick={() => {
      setSearchPanelOpen(false);
      setSearchOpen(false);
    }}
  >
    <div
      id="amimap-searchbox"
      style={{
        width: isMobile ? "92vw" : "520px",
        maxWidth: "520px",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          background: "rgba(255,255,255,0.98)",
          padding: isMobile ? "12px 12px" : "10px 12px",
          borderRadius: "14px",
          boxShadow: "0 2px 12px rgba(0,0,0,0.22)",
          border: "1px solid rgba(0,0,0,0.08)",
        }}
      >
        <input
          value={searchText}
          onChange={(e) => {
            setSearchText(e.target.value);
            const v = (e.target.value || "").trim();
            if (!v) setSearchOpen(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") runSearch();
          }}
          placeholder="리스트번호 / 계기번호 / 주소 검색"
          style={{
            flex: 1,
            padding: isMobile ? "14px 12px" : "12px 12px",
            borderRadius: "12px",
            border: "1px solid #ddd",
            outline: "none",
            fontSize: isMobile ? "16px" : "14px",
            boxSizing: "border-box",
          }}
        />

        {searchText?.trim() && (
          <button
            onClick={() => {
              setSearchText("");
              setSearchResults([]);
              setSearchOpen(false);
            }}
            style={{
              padding: isMobile ? "14px 12px" : "12px 12px",
              borderRadius: "12px",
              border: "1px solid #ddd",
              background: "#fff",
              cursor: "pointer",
              fontWeight: 900,
              fontSize: isMobile ? "14px" : "12px",
              whiteSpace: "nowrap",
            }}
          >
            ✕
          </button>
        )}

        <button
          onClick={runSearch}
          style={{
            padding: isMobile ? "14px 14px" : "12px 12px",
            borderRadius: "12px",
            border: "none",
            background: "#007bff",
            color: "white",
            cursor: "pointer",
            fontWeight: 900,
            fontSize: isMobile ? "14px" : "12px",
            whiteSpace: "nowrap",
          }}
        >
          검색
        </button>

        <button
          onClick={() => {
            setSearchPanelOpen(false);
            setSearchOpen(false);
          }}
          style={{
            padding: isMobile ? "14px 12px" : "12px 12px",
            borderRadius: "12px",
            border: "1px solid #ddd",
            background: "#fff",
            cursor: "pointer",
            fontWeight: 900,
            fontSize: isMobile ? "14px" : "12px",
            whiteSpace: "nowrap",
          }}
        >
          닫기
        </button>
      </div>

      {searchOpen && searchResults.length > 1 && (
        <div
          style={{
            marginTop: 8,
            background: "rgba(255,255,255,0.98)",
            border: "1px solid rgba(0,0,0,0.08)",
            borderRadius: "14px",
            boxShadow: "0 2px 12px rgba(0,0,0,0.18)",
            overflow: "hidden",
            maxHeight: isMobile ? "55vh" : "360px",
            overflowY: "auto",
          }}
        >
          {searchResults.slice(0, 25).map((r) => (
            <button
              key={r.key}
              onClick={() => moveToSearchResult(r)}
              style={{
                width: "100%",
                textAlign: "left",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                padding: isMobile ? "14px 12px" : "12px 12px",
                borderBottom: "1px solid rgba(0,0,0,0.06)",
              }}
            >
              <div style={{ fontWeight: 900, fontSize: isMobile ? "15px" : "13px" }}>
                {r.address || "(주소 없음)"} {r.count > 1 ? `(+${r.count - 1})` : ""}
              </div>
              <div style={{ marginTop: 3, color: "#666", fontSize: isMobile ? "13px" : "11px" }}>
                리스트번호: {r.list_no || "-"} · 계기번호: {r.meter_id || "-"}
              </div>
            </button>
          ))}
          {searchResults.length > 25 && (
            <div style={{ padding: "10px 12px", fontSize: "12px", color: "#666" }}>
              결과가 많아 25개까지만 표시합니다. 검색어를 더 구체적으로 입력해주세요.
            </div>
          )}
        </div>
      )}
    </div>
  </div>
)}

      {/* ⚙️ 마커 개수 필터 패널(버튼 눌렀을 때만 표시) */}
{filterPanelOpen && (
  <div
    style={{
      position: "fixed",
      inset: 0,
      zIndex: 1000000,
      background: "rgba(0,0,0,0.25)",
      display: "flex",
      justifyContent: "center",
      alignItems: "flex-start",
      padding: "70px 12px 16px",
      boxSizing: "border-box",
    }}
    onClick={() => setFilterPanelOpen(false)}
  >
    <div
      className="amimap-filter-panel-scroll"
      style={{
        width: isMobile ? "92vw" : "380px",
        background: "rgba(255,255,255,0.98)",
        borderRadius: "14px",
        boxShadow: "0 2px 12px rgba(0,0,0,0.22)",
        border: "1px solid rgba(0,0,0,0.08)",
        padding: "12px",
        boxSizing: "border-box",
        maxHeight: "calc(100dvh - 86px)",
        overflowY: "scroll",
        overflowX: "hidden",
        overscrollBehavior: "contain",
        WebkitOverflowScrolling: "touch",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ fontWeight: 900, fontSize: isMobile ? "16px" : "14px", marginBottom: 10 }}>
        마커 개수 필터
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="number"
          min="1"
          value={minMarkerCount}
          onChange={(e) => setMinMarkerCount(e.target.value)}
          placeholder="예: 3"
          style={{
            flex: 1,
            padding: isMobile ? "14px 12px" : "12px 10px",
            fontSize: isMobile ? "16px" : "14px",
            borderRadius: "12px",
            border: "1px solid #ccc",
            boxSizing: "border-box",
          }}
        />

        <button
          onClick={() => {
            handleApplyFilter();
            setFilterPanelOpen(false);
          }}
          style={{
            padding: isMobile ? "14px 14px" : "12px 12px",
            fontSize: isMobile ? "14px" : "12px",
            borderRadius: "12px",
            border: "none",
            background: "#007bff",
            color: "white",
            cursor: "pointer",
            fontWeight: 900,
            whiteSpace: "nowrap",
          }}
        >
          적용
        </button>

        <button
          onClick={() => setFilterPanelOpen(false)}
          style={{
            padding: isMobile ? "14px 12px" : "12px 12px",
            fontSize: isMobile ? "14px" : "12px",
            borderRadius: "12px",
            border: "1px solid #ddd",
            background: "#fff",
            cursor: "pointer",
            fontWeight: 900,
            whiteSpace: "nowrap",
          }}
        >
          닫기
        </button>
      </div>

      <div style={{ marginTop: 8, fontSize: isMobile ? "13px" : "12px", color: "#555" }}>
        비우면 전체 표시
      </div>

      <div style={{ marginTop: 14, borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: 12 }}>
        <div style={{ fontWeight: 900, fontSize: isMobile ? "16px" : "14px", marginBottom: 8 }}>
          계기 타입 필터
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={() => setMeterTypeFilters([])}
            style={{
              padding: isMobile ? "10px 10px" : "7px 8px",
              borderRadius: "10px",
              border: "1px solid #ddd",
              background: meterTypeFilters.length === 0 ? "#f1f3f5" : "#fff",
              fontWeight: 900,
              cursor: "pointer",
              fontSize: isMobile ? "13px" : "12px",
            }}
          >
            전체
          </button>

          {availableMeterTypes.map((t) => {
            const checked = meterTypeFilters.length === 0 || meterTypeFilters.includes(t);

            const toggle = () => {
              setMeterTypeFilters((prev) => {
                const base = prev.length === 0 ? [...availableMeterTypes] : [...prev];
                const has = base.includes(t);
                const next = has ? base.filter((x) => x !== t) : [...base, t];
                return next;
              });
            };

            return (
              <label
                key={t}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  cursor: "pointer",
                  userSelect: "none",
                  padding: isMobile ? "10px 10px" : "7px 8px",
                  borderRadius: "10px",
                  border: "1px solid rgba(0,0,0,0.08)",
                  background: checked ? "#f1f3f5" : "#fff",
                  fontWeight: 900,
                }}
              >
                <input type="checkbox" checked={checked} onChange={toggle} style={{ width: 16, height: 16 }} />
                <span style={{ fontSize: isMobile ? "14px" : "12px" }}>{t}</span>
              </label>
            );
          })}
        </div>

        <div style={{ marginTop: 8, fontSize: isMobile ? "13px" : "12px", color: "#555" }}>
          아무것도 선택 안 하면 전체 표시
        </div>

        <div style={{ marginTop: 14, borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: 12 }}>
          <div style={{ fontWeight: 900, fontSize: isMobile ? "16px" : "14px", marginBottom: 8 }}>
            통신방식 필터
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              onClick={() => setCommTypeFilters([])}
              style={{
                padding: isMobile ? "10px 10px" : "7px 8px",
                borderRadius: "10px",
                border: "1px solid #ddd",
                background: commTypeFilters.length === 0 ? "#f1f3f5" : "#fff",
                fontWeight: 900,
                cursor: "pointer",
                fontSize: isMobile ? "13px" : "12px",
              }}
            >
              전체
            </button>

            {availableCommTypes.length === 0 ? (
              <div style={{ padding: isMobile ? "10px 10px" : "7px 8px", color: "#64748b", fontSize: isMobile ? "13px" : "12px" }}>
                통신방식 데이터가 없습니다.
              </div>
            ) : (
              availableCommTypes.map((t) => {
                const checked = commTypeFilters.length === 0 || commTypeFilters.includes(t);

                const toggle = () => {
                  setCommTypeFilters((prev) => {
                    const base = prev.length === 0 ? [...availableCommTypes] : [...prev];
                    const has = base.includes(t);
                    const next = has ? base.filter((x) => x !== t) : [...base, t];
                    return next;
                  });
                };

                return (
                  <label
                    key={t}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      cursor: "pointer",
                      userSelect: "none",
                      padding: isMobile ? "10px 10px" : "7px 8px",
                      borderRadius: "10px",
                      border: "1px solid rgba(0,0,0,0.08)",
                      background: checked ? "#f1f3f5" : "#fff",
                      fontWeight: 900,
                    }}
                  >
                    <input type="checkbox" checked={checked} onChange={toggle} style={{ width: 16, height: 16 }} />
                    <span style={{ fontSize: isMobile ? "14px" : "12px" }}>{t}</span>
                  </label>
                );
              })
            )}
          </div>

          <div style={{ marginTop: 8, fontSize: isMobile ? "13px" : "12px", color: "#555" }}>
            계기 타입 필터와 동시에 적용됩니다. 아무것도 선택 안 하면 전체 표시
          </div>
        </div>
      </div>
    </div>
  </div>
)}

      {/* 🧾 미좌표 목록 모달 */}
{noCoordModalOpen && (
  <div
    style={{
      position: "fixed",
      inset: 0,
      zIndex: 1000000,
      background: "rgba(0,0,0,0.25)",
      display: "flex",
      justifyContent: "center",
      alignItems: "flex-start",
      paddingTop: 70,
    }}
    onClick={() => setNoCoordModalOpen(false)}
  >
    <div
      style={{
        width: isMobile ? "92vw" : "640px",
        maxWidth: "640px",
        background: "rgba(255,255,255,0.98)",
        borderRadius: "14px",
        boxShadow: "0 2px 12px rgba(0,0,0,0.22)",
        border: "1px solid rgba(0,0,0,0.08)",
        padding: "12px",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ fontWeight: 900, fontSize: isMobile ? "16px" : "14px" }}>
          미좌표 목록 ({noCoordRows.length})
        </div>

        <button
          onClick={() => setNoCoordModalOpen(false)}
          style={{
            padding: isMobile ? "12px 12px" : "10px 12px",
            borderRadius: "12px",
            border: "1px solid #ddd",
            background: "#fff",
            cursor: "pointer",
            fontWeight: 900,
            fontSize: isMobile ? "14px" : "12px",
            whiteSpace: "nowrap",
          }}
        >
          닫기
        </button>
      </div>

      <div style={{ marginTop: 10, fontSize: isMobile ? "13px" : "12px", color: "#666" }}>
        (인입전산화 | 인입주 | 계기번호 | 계기타입 | 통신방식 | 주소)
      </div>

      <div
        style={{
          marginTop: 10,
          maxHeight: isMobile ? "70vh" : "520px",
          overflowY: "auto",
          border: "1px solid rgba(0,0,0,0.08)",
          borderRadius: "12px",
          background: "white",
        }}
      >
        {noCoordRows.length === 0 ? (
          <div style={{ padding: "12px", color: "#666", fontSize: isMobile ? "14px" : "12px" }}>
            미좌표 항목이 없습니다.
          </div>
        ) : (
          noCoordRows.map((r, idx) => (
            <div
              key={`${normalizeMeterId(r?.meter_id)}_${idx}`}
              style={{
                padding: isMobile ? "12px 12px" : "10px 12px",
                borderBottom: "1px solid rgba(0,0,0,0.06)",
                fontSize: isMobile ? "14px" : "12px",
                lineHeight: 1.35,
                wordBreak: "break-word",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <div style={{ flex: 1 }}>
                {[
                  String(r?.inipju_digital ?? "").trim() || "-",
                  String(r?.inipju ?? "").trim() || "-",
                  String(r?.meter_id ?? "").trim() || "-",
                  getMeterType(r?.meter_id),
                  String(r?.comm_type ?? "").trim() || "-",
                  pickAddress(r) || "-",
                ].join(" | ")}
              </div>

              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
  {(() => {
    const st = String(r?.status || "미방문");
    const isDone = st === "완료";
    const isBad = st === "불가";

    const baseBtn = {
      padding: isMobile ? "8px 10px" : "7px 9px",
      borderRadius: "10px",
      fontWeight: 900,
      cursor: "pointer",
      border: "1px solid rgba(0,0,0,0.18)",
      background: "transparent",   // ✅ 기본 무색
      color: "#111",               // ✅ 기본 검은 글씨
    };

    return (
      <>
        <button
          onClick={(e) => {
            e.stopPropagation();
            const st = String(r?.status || "미방문");
            updateStatusNoCoord(r?.meter_id, st === "완료" ? "미방문" : "완료");
          }}
          style={{
            ...baseBtn,
            background: isDone ? "green" : "transparent",
            border: isDone ? "1px solid green" : baseBtn.border,
            color: isDone ? "white" : "#111",
            boxShadow: isDone ? "0 2px 6px rgba(0,0,0,0.18)" : "none",
            opacity: isDone ? 0.95 : 1,
          }}
        >
          완
        </button>

        <button
          onClick={(e) => {
            e.stopPropagation();
            const st = String(r?.status || "미방문");
            updateStatusNoCoord(r?.meter_id, st === "불가" ? "미방문" : "불가");
          }}
          style={{
            ...baseBtn,
            background: isBad ? "red" : "transparent",
            border: isBad ? "1px solid red" : baseBtn.border,
            color: isBad ? "white" : "#111",
            boxShadow: isBad ? "0 2px 6px rgba(0,0,0,0.18)" : "none",
            opacity: isBad ? 0.95 : 1,
          }}
        >
          불
        </button>
      </>
    );
  })()}
</div>

            </div>
          ))
        )}
      </div>
    </div>
  </div>
)}





      {/* 왼쪽 상단 상태 카운트 + 검색/필터 */}
<div
  style={{
    position: "fixed",
    top: 10,
    left: 10,
    background: "white",
    padding: isMobile ? "10px 12px" : "8px 12px",
    borderRadius: "10px",
    boxShadow: "0 2px 8px rgba(0,0,0,0.18)",
    zIndex: 999999,
    fontSize: isMobile ? "13px" : "12px",
    transform: `scale(${isMobile ? 0.665 : 0.546})`,
    transformOrigin: "top left",
  }}
>
  {/* ✅ 1행: 완료/불가/미방문 (3칸) */}
  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
    {STATUS_OPTIONS.map((s) => {
      const active = statusFilters.length === 0 || statusFilters.includes(s);

      const toggle = () => {
        setStatusFilters((prev) => {
          const base = prev.length === 0 ? [...STATUS_OPTIONS] : [...prev];
          const has = base.includes(s);
          const next = has ? base.filter((x) => x !== s) : [...base, s];
          return next; // []이면 전체로 취급(렌더Markers에서 statusSet=null)
        });
      };

      return (
        <button
          key={s}
          onClick={toggle}
          style={{
            width: "100%",
            padding: isMobile ? "10px 10px" : "7px 8px",
            borderRadius: "10px",
            border: "1px solid rgba(0,0,0,0.08)",
            background: active ? "#f1f3f5" : "#fff",
            fontWeight: 900,
            cursor: "pointer",
            fontSize: isMobile ? "14px" : "12px",
            whiteSpace: "nowrap",
          }}
        >
          {s} : {counts[s] || 0}
        </button>
      );
    })}
  </div>

  {/* ✅ 2행: 전체 / 주소ON (3칸 중 2칸 사용) */}
  <div
    style={{
      marginTop: 8,
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: 8,
    }}
  >
    <button
      onClick={() => setUseRoadAddress((v) => !v)}
      style={{
        width: "100%",
        padding: isMobile ? "10px 10px" : "7px 8px",
        borderRadius: "10px",
        border: "1px solid #ddd",
        background: useRoadAddress ? "#f1f3f5" : "#fff",
        fontWeight: 900,
        cursor: "pointer",
        fontSize: isMobile ? "14px" : "12px",
        whiteSpace: "nowrap",
      }}
      >
      {useRoadAddress ? "도로명" : "지번"}
    </button>


    <button
      onClick={() => setShowAddressLabels((v) => !v)}
      style={{
        width: "100%",
        padding: isMobile ? "10px 10px" : "7px 8px",
        borderRadius: "10px",
        border: "1px solid #ddd",
        background: showAddressLabels ? "#f1f3f5" : "#fff",
        fontWeight: 900,
        cursor: "pointer",
        fontSize: isMobile ? "14px" : "12px",
        whiteSpace: "nowrap",
      }}
    >
      주소{showAddressLabels ? "ON" : "OFF"}
    </button>

    {/* 3번째 칸은 비워둠(원하면 여기다 다른 버튼/표시 추가 가능) */}
    <button
  onClick={() => {
    setSearchPanelOpen(false);
    setSearchOpen(false);
    setFilterPanelOpen(false);
    setNoCoordModalOpen(true);
  }}
  style={{
    width: "100%",
    padding: isMobile ? "10px 10px" : "7px 8px",
    borderRadius: "10px",
    border: "1px solid #ddd",
    background: noCoordRows.length ? "#fff" : "#f8f9fa",
    fontWeight: 900,
    cursor: "pointer",
    fontSize: isMobile ? "14px" : "12px",
    whiteSpace: "nowrap",
  }}
>
  미좌표 {noCoordRows.length}
</button>
  </div>

  {/* ✅ 3행: 검색 / 필터 (2칸) */}
  <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
    <button
      onClick={() => {
        setFilterPanelOpen(false);
        setSearchPanelOpen(true);
        setTimeout(() => {
          try {
            document
              .getElementById("amimap-searchbox")
              ?.querySelector("input")
              ?.focus?.();
          } catch {}
        }, 0);
      }}
      style={{
        width: "100%",
        padding: isMobile ? "10px 10px" : "7px 8px",
        borderRadius: "10px",
        border: "1px solid #ddd",
        background: "#fff",
        fontWeight: 900,
        cursor: "pointer",
        fontSize: isMobile ? "14px" : "12px",
        whiteSpace: "nowrap",
      }}
    >
     🔎 검색
    </button>

    <button
      onClick={() => {
        setSearchPanelOpen(false);
        setSearchOpen(false);
        setFilterPanelOpen(true);
      }}
      style={{
        width: "100%",
        padding: isMobile ? "10px 10px" : "7px 8px",
        borderRadius: "10px",
        border: "1px solid #ddd",
        background: "#fff",
        fontWeight: 900,
        cursor: "pointer",
        fontSize: isMobile ? "14px" : "12px",
        whiteSpace: "nowrap",
      }}
    >
     ⚙️ 필터
    </button>
  </div>
</div>


      {/* ➕ 임의 마커 추가 버튼 + 로그아웃 버튼 (오른쪽 상단) */}
      <div
        style={{
          position: "fixed",
          top: 14,
          right: 14,
          zIndex: 999999,
          display: "flex",
          flexDirection: "column",
          gap: 8,
          alignItems: "flex-end",
        }}
      >
        <button
          onClick={handleLogout}
          style={{
            padding: "10px 14px",
            borderRadius: "10px",
            border: "none",
            background: "#6c757d",
            color: "white",
            cursor: "pointer",
            fontWeight: 800,
            boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
          }}
        >
          로그아웃
        </button>

        <button
          disabled={AUTH_MAP_PREVIEW && isAdmin}
          onClick={() => {
            if (AUTH_MAP_PREVIEW && isAdmin) return;
            setIsAddMarkerMode((v) => {
              const next = !v;
              if (!next) cleanupDraftMarker(); // 끌 때 임시 마커/입력창 정리
              return next;
            });
          }}
          style={{
            padding: "10px 14px",
            borderRadius: "10px",
            border: "none",
            background: isAddMarkerMode ? "#dc3545" : "#28a745",
            color: "white",
            cursor: "pointer",
            fontWeight: 800,
            boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
          }}
        >
          {isAddMarkerMode ? "✕ 추가 취소" : "➕ 추가"}
        </button>
      </div>

      {isAddMarkerMode && (
        <div
          style={{
            position: "fixed",
            top: 110,
            right: 14,
            zIndex: 999999,
            background: "rgba(255,255,255,0.95)",
            border: "1px solid #ddd",
            borderRadius: "10px",
            padding: "8px 10px",
            fontSize: "12px",
            boxShadow: "0 2px 8px rgba(0,0,0,0.18)",
            lineHeight: 1.35,
          }}
        >
          1) 지도 클릭 → 임시 마커 생성<br />
          2) 드래그로 위치 조정<br />
          3) 마커 다시 클릭 → 텍스트 입력/저장
        </div>
      )}

      <button
        onClick={toggleMapType}
        style={{
          position: "fixed",
          bottom: 20,
          left: 20,
          zIndex: 999999,
          padding: "10px 14px",
          borderRadius: "8px",
          border: "none",
          background: "#333",
          color: "white",
          cursor: "pointer",
        }}
      >
        🗺️ 지도 전환 ({mapType === "ROADMAP" ? "스카이뷰" : "일반"})
      </button>

      {isAdmin && (
        <button
          onClick={openAdminPage}
          style={{
            position: "fixed",
            bottom: 68,
            right: 20,
            zIndex: 999999,
            padding: "10px 14px",
            borderRadius: "8px",
            border: "none",
            background: "#111827",
            color: "white",
            cursor: "pointer",
            fontWeight: 800,
            boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
          }}
        >
          ⚙️ 관리자 페이지
        </button>
      )}

      {isAdmin && (
        <div
          style={{
            position: "fixed",
            bottom: 20,
            right: 20,
            zIndex: 999999,
            background: "rgba(128,0,128,0.8)",
            color: "white",
            padding: "8px 12px",
            borderRadius: "8px",
            fontWeight: "bold",
            fontSize: "14px",
            boxShadow: "0 2px 6px rgba(0,0,0,0.3)",
          }}
        >
          👑 관리자 모드
        </div>
      )}

      <div id="map" style={{ width: "100%", height: "100vh" }}></div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
