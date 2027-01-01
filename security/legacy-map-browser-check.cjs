const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const XLSX = require("xlsx");
(async()=>{
 const secure=process.env.VITE_AMIMAPER_AUTH_MAP_PREVIEW==="true";
 const legacyIdMode=process.env.VITE_AMIMAPER_LEGACY_ID_PREVIEW==="true";
 const loginGateMode=process.env.VITE_AMIMAPER_LOGIN_GATE_PREVIEW==="true";
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  const meter="00012345678",missing="00012345679",mac="AABBCC112233",phone="01000000000";
  const rows=[{"계기번호":meter,"주소":"가상시 테스트동 1","도로명주소":"가상도로 1","모뎀MAC":mac,"고객연락처":phone,"M/S":"M","통신방식":"KS-PLC","리스트번호":"1",lat:36,lng:127},{"계기번호":missing,"주소":"미좌표시 별개동 900","통신방식":"LTE","리스트번호":"2"}];
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),"fixture");
  const workbook=XLSX.write(book,{bookType:"xlsx",type:"buffer"});
  const account={id:"fixture-worker",password:"fixture-password",data_file:"fixture.xlsx",worker_type:"개통",info:"ON",can_view_others:false};
  const writes=[],statuses=new Map(),custom=new Map(),markerWrites=[];
  let rejectStatus=true,emptyStatus=false;
  let resetCalls=0,resetStatusCalls=0,lastResetOp="",resetOutcome="pending_review";
  let stagePath="",stageCalls=0,stageUploads=0,stageConfirms=0;
  let managedProfile={worker_type:"모뎀작업자",can_view_others:false,Group:1,category:2},profileEdits=0;
  let rejectMarker=false,adminAal="aal1",managedFile="fixture.xlsx",assignmentCalls=0,rejectAssignment=false;
  let legacyLogins=0,secureWrites=0,logout=0,profileMode="linked",mapReads=0,adminLocationReads=0;
  let firstLoginCalls=0,firstLoginFailure=true;
  const authUser={id:"12345678-1234-4234-8234-123456789abc",aud:"authenticated",role:"authenticated",email:"fixture@example.invalid",app_metadata:{},user_metadata:{},created_at:"2026-01-01T00:00:00Z"};
  const loginIdentifier=legacyIdMode?account.id:authUser.email;
  const expectedEmail=legacyIdMode?require("node:crypto").createHash("sha256").update(account.id).digest("hex")+"@amimaper.example.com":authUser.email;
  const tokenFor=aal=>[Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"),Buffer.from(JSON.stringify({sub:authUser.id,aal,amr:[{method:"password",timestamp:Math.floor(Date.now()/1000)},...(aal==="aal2"?[{method:"totp",timestamp:Math.floor(Date.now()/1000)}]:[])],exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),Buffer.alloc(32,7).toString("base64url")].join(".");
  const jwt=tokenFor("aal1"),jwt2=tokenFor("aal2");
  const factor={id:"11111111-1111-4111-8111-111111111111",factor_type:"totp",status:"verified",friendly_name:"fixture OTP",created_at:"2026-01-01T00:00:00Z",updated_at:"2026-01-01T00:00:00Z"};
  const userFor=()=>profileMode==="adminReadOnly"?{...authUser,factors:[factor]}:authUser;
  await context.addInitScript(()=>{
   window.__copied=[];
   Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async t=>{window.__copied.push(t);}}});
   Object.defineProperty(navigator,"geolocation",{configurable:true,value:undefined});
   class LatLng{constructor(lat,lng){this.lat=lat;this.lng=lng;}getLat(){return this.lat;}getLng(){return this.lng;}}
   class MapStub{constructor(el,opts){this.el=el;this.level=opts.level;this.center=opts.center;}
    getLevel(){return this.level;}setLevel(n){this.level=n;}setCenter(p){this.center=p;}panTo(p){this.center=p;}setMapTypeId(){}relayout(){}
    getBounds(){return {getSouthWest:()=>new LatLng(33,124),getNorthEast:()=>new LatLng(39,132)};}
   }
   class Overlay{constructor(o){this.content=o.content;this.position=o.position;}
    setMap(map){this.content?.remove();if(map&&this.content){this.content.dataset.fixtureOverlay="1";map.el.appendChild(this.content);}}
    getContent(){return this.content;}getPosition(){return this.position;}setPosition(p){this.position=p;}
   }
   const handlers=new WeakMap();
   const emit=(target,name,event)=>{for(const fn of handlers.get(target)?.[name]||[])fn(event);};
   class Marker{constructor(o){this.position=o.position;this.el=document.createElement("button");this.el.textContent="fixture pin";this.el.dataset.fixturePin="1";this.el.addEventListener("click",()=>emit(this,"click"));}setMap(map){this.el.remove();if(map)map.el.appendChild(this.el);}getPosition(){return this.position;}setPosition(p){this.position=p;}setDraggable(){}}
   const oldMap=MapStub;
   window.__fixtureMapClick=()=>emit(window.__fixtureMap,"click",{latLng:new LatLng(36.1,127.1)});
   class InteractiveMap extends oldMap{constructor(el,opts){super(el,opts);window.__fixtureMap=this;}}
   window.kakao={maps:{Map:InteractiveMap,LatLng,CustomOverlay:Overlay,Marker,MapTypeId:{ROADMAP:1,HYBRID:2},event:{addListener(target,name,fn){const h=handlers.get(target)||{};(h[name]||=[]).push(fn);handlers.set(target,h);},removeListener(target,name,fn){const h=handlers.get(target);if(h?.[name])h[name]=h[name].filter(f=>f!==fn);}},services:{Status:{OK:"OK"},Geocoder:class{coord2Address(a,b,cb){cb([],"ZERO_RESULT");}addressSearch(a,cb){cb([],"ZERO_RESULT");}}}}};
  });
  await context.route("**/*",async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin==="http://127.0.0.1:4173")return route.continue();
   if(loginGateMode&&u.origin==="http://127.0.0.1:54325"){
    const headers={"access-control-allow-origin":"http://127.0.0.1:4173","access-control-allow-headers":"authorization, content-type","access-control-allow-methods":"POST, OPTIONS"};
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
    assert.equal(u.pathname,"/first-login");assert.equal(req.method(),"POST");
    assert.equal(req.headers().authorization,"Bearer "+jwt);
    assert.equal(profileMode,"passwordPending");
    const p=req.postDataJSON();assert.deepEqual(Object.keys(p).sort(),["operationId","password"]);
    assert.equal(p.password,"fixture-new-password!");firstLoginCalls++;
    if(firstLoginFailure){profileMode="reviewPending";return route.fulfill({status:409,headers,contentType:"application/json",body:JSON.stringify({error:"change_not_confirmed",operationId:p.operationId})});}
    account.password=p.password;profileMode="linked";return route.fulfill({status:200,headers,contentType:"application/json",body:JSON.stringify({ok:true,operationId:p.operationId})});
   }
   if(u.origin!=="http://127.0.0.1:54321")return route.abort();
   const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"};
   const reply=(status,body)=>route.fulfill({status,headers,contentType:"application/json",body:JSON.stringify(body)});
   if(req.method()==="OPTIONS")return reply(200,{});
   if(secure){
    if(u.pathname==="/auth/v1/token"){
     if(u.searchParams.get("grant_type")==="password"){assert.equal(req.postDataJSON().email,expectedEmail);assert.equal(req.postDataJSON().password,account.password);}
     return reply(200,{access_token:adminAal==="aal2"?jwt2:jwt,refresh_token:"mock-refresh",token_type:"bearer",expires_in:3600,user:userFor()});
    }
    if(u.pathname==="/auth/v1/user")return reply(200,userFor());
    if(u.pathname===("/auth/v1/factors/"+factor.id+"/challenge"))return reply(200,{id:"fixture-challenge",type:"totp",expires_at:Math.floor(Date.now()/1000)+60});
    if(u.pathname===("/auth/v1/factors/"+factor.id+"/verify")){
     assert.equal(req.postDataJSON().challenge_id,"fixture-challenge");
     if(req.postDataJSON().code!=="123456")return reply(400,{message:"Invalid code",error_code:"mfa_verification_failed"});
     adminAal="aal2";return reply(200,{access_token:jwt2,refresh_token:"mock-refresh",token_type:"bearer",expires_in:3600,user:userFor()});
    }
    if(u.pathname==="/auth/v1/logout"){logout++;adminAal="aal1";return reply(200,{});}
    if(u.pathname.startsWith("/rest/v1/")||u.pathname.startsWith("/storage/v1/"))assert.equal(req.headers().authorization,"Bearer "+(adminAal==="aal2"?jwt2:jwt));
    if(u.pathname==="/rest/v1/rpc/amimaper_login_gate"){
     assert(loginGateMode);
     return reply(200,profileMode==="unlinked"?"unavailable":profileMode==="passwordPending"?"password_change_required":profileMode==="reviewPending"?"review_required":profileMode==="adminReadOnly"&&adminAal!=="aal2"?"mfa_required":"ready");
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_auth_profile"){
     if(loginGateMode)assert(!(profileMode==="adminReadOnly"&&adminAal!=="aal2")&&!["passwordPending","reviewPending"].includes(profileMode),"Profile before login gate");
     const {password,...p}=account;
     return reply(200,profileMode==="unlinked"?[]:[{...p,data_file:profileMode==="adminReadOnly"?"":profileMode==="reassigned"?"different.xlsx":p.data_file,worker_type:["admin","adminReadOnly"].includes(profileMode)?"관리자":p.worker_type}]);
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_reserve_upload_stage"){
     assert.equal(profileMode,"adminReadOnly");assert.equal(adminAal,"aal2");const p=req.postDataJSON();assert.equal(p.p_file,"stage-fixture.xlsx");assert(p.p_bytes>0);stagePath="incoming/secure/"+p.p_operation+".xlsx";stageCalls++;return reply(200,stagePath);
    }
    if(u.pathname==="/storage/v1/object/excels/"+stagePath&&stagePath){
     assert.equal(adminAal,"aal2");assert.equal(req.method(),"POST");assert.equal(req.headers()["x-upsert"],"false");stageUploads++;return reply(200,{Key:"excels/"+stagePath});
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_upload_batch_progress"){
     assert.equal(adminAal,"aal2");assert.equal(profileMode,"adminReadOnly");const p=req.postDataJSON();assert.deepEqual(Object.keys(p),["p_operation"]);if("incoming/secure/"+p.p_operation+".xlsx"!==stagePath)return reply(403,{message:"fixture denied"});return reply(200,{processed:35,total:371,status:"processing"});
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_confirm_upload_stage"){
     assert.equal(adminAal,"aal2");assert.equal("incoming/secure/"+req.postDataJSON().p_operation+".xlsx",stagePath);stageConfirms++;return reply(200,"staged");
    }
    if(u.pathname==="/functions/v1/process-excel-upload")throw Error("Legacy processor called from secure map");
    if(u.pathname==="/functions/v1/amimaper-password-reset-preview"){
     assert.equal(profileMode,"adminReadOnly");assert.equal(req.headers().authorization,"Bearer "+jwt2);assert.equal(req.method(),"POST");
     const p=req.postDataJSON();
     if(p.action==="reset"){assert.equal(p.target,"fixture-managed-worker");assert.equal(p.password,"fixture-only-password");assert.deepEqual(Object.keys(p).sort(),["action","operationId","password","target"]);lastResetOp=p.operationId;resetCalls++;return reply(409,{error:"reset_not_confirmed",operationId:lastResetOp});}
     assert.equal(p.action,"status");assert.deepEqual(Object.keys(p).sort(),["action","operationId"]);assert.equal(p.operationId,lastResetOp);resetStatusCalls++;return reply(200,{operationId:lastResetOp,status:resetOutcome});
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_admin_edit_profile"){
     assert.equal(adminAal,"aal2");assert.equal(profileMode,"adminReadOnly");
     const p=req.postDataJSON();assert.equal(p.p_target,"fixture-managed-worker");assert.deepEqual(p.p_expected,managedProfile);assert.deepEqual(Object.keys(p.p_next).sort(),["Group","can_view_others","category","worker_type"].sort());
     managedProfile=p.p_next;profileEdits++;return reply(200,managedProfile);
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_admin_assign_file"){
     assert.equal(profileMode,"adminReadOnly");assert.equal(adminAal,"aal2");assignmentCalls++;
     const p=req.postDataJSON();assert.equal(p.p_target,"fixture-managed-worker");assert.equal(p.p_expected,managedFile);
     if(rejectAssignment)return reply(403,{code:"42501",message:"Denied"});
     managedFile=p.p_file;return reply(200,managedFile);
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_admin_locations"){
     assert.equal(profileMode,"adminReadOnly");if(loginGateMode)assert.equal(adminAal,"aal2");adminLocationReads++;
     return reply(200,[{user_id:"fixture-location-worker",worker_type:"모뎀작업자",data_file:"fixture.xlsx",lat:36,lng:127,address:"가상",updated_at:new Date().toISOString()}]);
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_marker_write"||u.pathname==="/rest/v1/rpc/amimaper_marker_delete"){
     const p=req.postDataJSON();assert.equal(p.p_file,account.data_file);assert.equal(p.created_by,undefined);
     markerWrites.push({name:u.pathname.split("/").pop(),...p});
     if(rejectMarker)return reply(403,{code:"42501",message:"Denied"});
     if(u.pathname.endsWith("_delete"))custom.delete(p.p_id);
     else custom.set(p.p_id,{id:p.p_id,lat:p.p_lat,lng:p.p_lng,text:p.p_text,updated_at:new Date().toISOString()});
     return reply(200,[]);
    }
    if(u.pathname==="/rest/v1/rpc/amimaper_save_status"){
     const p=req.postDataJSON();assert.equal(p.p_file,account.data_file);
     if(rejectStatus)return reply(409,{code:"23505",message:"fixture conflict"});
     if(emptyStatus)return reply(200,[]);
     secureWrites++;
     assert.equal(typeof p.p_no_coord,"boolean");
     for(const row of p.p_rows){assert.equal(row.user_id,undefined);assert.equal(row.data_file,undefined);const saved={...row,status:p.p_status,user_id:account.id,data_file:p.p_file,updated_at:new Date().toISOString()};writes.push(saved);statuses.set(row.meter_id,saved);}
     return reply(200,p.p_rows.map(({meter_id})=>({meter_id})));
    }
   }
   if(u.pathname==="/rest/v1/users"){
    if(secure && profileMode==="adminReadOnly"){
     assert.equal(req.method(),"GET");assert.equal(u.searchParams.get("select"),"id,data_file,can_view_others,Group,category,worker_type,info");
     return reply(200,[{id:"fixture-managed-worker",...managedProfile,data_file:managedFile}]);
    }
    assert.equal(u.searchParams.get("id"),"eq."+account.id);
    if(secure)assert.equal(u.searchParams.get("select"),"info,worker_type");else legacyLogins++;
    if(secure)return reply(200,{info:account.info,worker_type:account.worker_type});
    return reply(200,req.headers().accept?.includes("vnd.pgrst.object")?account:[account]);
   }
   if(secure && profileMode==="adminReadOnly" && u.pathname==="/rest/v1/excel_files")return reply(200,[{id:1,file_name:"fixture.xlsx",status:"ready",progress_pct:100}]);
   if(secure && profileMode==="adminReadOnly" && u.pathname==="/storage/v1/object/list/excels")return reply(200,[{name:"fixture.xlsx",id:"fixture-object"}]);
   if(u.pathname==="/rest/v1/custom_markers"){
    if(req.method()==="GET"){assert.equal(u.searchParams.get("data_file"),"eq."+account.data_file);return reply(200,[...custom.values()]);}
    assert(!secure,"Direct marker write in authenticated map");
    if(req.method()==="POST"){const body=req.postDataJSON();const row=Array.isArray(body)?body[0]:body;assert.equal(row.data_file,account.data_file);custom.set(row.id,row);markerWrites.push(row);return reply(201,[{id:row.id}]);}
    if(req.method()==="DELETE"){custom.delete(u.searchParams.get("id").slice(3));markerWrites.push({deleted:true});return reply(200,[]);}
   }
   if(u.pathname==="/rest/v1/meters"){
    if(req.method()==="POST"){
     assert(!secure,"Direct write in authenticated map");
     if(rejectStatus)return reply(409,{code:"23505",message:"fixture conflict"});
     if(emptyStatus)return reply(200,[]);
     const body=req.postDataJSON();for(const row of body){assert.equal(row.data_file,account.data_file);assert.equal(row.user_id,account.id);writes.push(row);statuses.set(row.meter_id,row);}
     return reply(201,body.map(({meter_id})=>({meter_id})));
    }
    mapReads++;assert.equal(u.searchParams.get("data_file"),"eq."+account.data_file);
    const filter=u.searchParams.get("meter_id");
    const ids=filter?.slice(4,-1).split(",").map(s=>s.replace(/^"|"$/g,""));
    return reply(200,[...statuses.values()].map((row,i)=>({...row,id:i+1})).filter(row=>!ids||ids.includes(row.meter_id)));
   }
   if(u.pathname.includes("/storage/v1/object/")&&u.pathname.endsWith("/fixture.xlsx"))return route.fulfill({status:200,headers,contentType:"application/octet-stream",body:workbook});
   if(u.pathname.includes("/storage/v1/object/")&&u.pathname.endsWith("/geoCache_fixture.xlsx.json"))return reply(200,{"가상시 테스트동 1":{lat:36,lng:127},"완전히다른주소":{lat:37,lng:128}});
   return reply(200,[]);
  });
  const page=await context.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));page.on("dialog",d=>d.accept());
  await page.goto("http://127.0.0.1:4173");
  if(secure){
   await page.evaluate(()=>localStorage.setItem("amimap_user_id","forged-legacy-id"));
   for(const mode of ["unlinked","admin"]){
    profileMode=mode;
    await page.getByPlaceholder("아이디를 입력하세요").fill(loginIdentifier);
    await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
    await page.getByRole("button",{name:"로그인",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('input[type=password]')?.value==="");
    assert.equal(await page.locator("#map").count(),0);
    assert.equal(mapReads,0);
   }
   if(loginGateMode){
    for(const [mode,heading] of [["passwordPending","최초 비밀번호 변경 필요"],["reviewPending","계정 검토 필요"]]){
     profileMode=mode;
     await page.getByPlaceholder("아이디를 입력하세요").fill(loginIdentifier);
     await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
     await page.getByRole("button",{name:"로그인",exact:true}).click();
     await page.getByRole("heading",{name:heading}).waitFor();
     assert.equal(await page.locator("#map").count(),0);
     assert.equal(mapReads,0);
     await page.reload();
     await page.getByRole("heading",{name:heading}).waitFor();
     assert.equal(await page.locator("#map").count(),0);
     const reload=page.waitForEvent("load");
     await page.getByRole("button",{name:"로그인 취소"}).click();
     await reload;
     await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
    }
    for(const failure of [true,false]){
     firstLoginFailure=failure;profileMode="passwordPending";
     await page.getByPlaceholder("아이디를 입력하세요").fill(loginIdentifier);
     await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
     await page.getByRole("button",{name:"로그인",exact:true}).click();
     await page.getByRole("heading",{name:"최초 비밀번호 변경 필요"}).waitFor();
     const pw=page.getByLabel("최초 로그인 새 비밀번호",{exact:true}),cf=page.getByLabel("최초 로그인 새 비밀번호 확인",{exact:true}),submit=page.getByRole("button",{name:"최초 비밀번호 변경",exact:true});
     const before=firstLoginCalls;
     await pw.fill("fixture-new-password!");await cf.fill("wrong");await submit.click();
     await page.getByText("새 비밀번호 16자 이상, UTF-8 64바이트 이하 및 확인값을 확인하세요.",{exact:true}).waitFor();assert.equal(firstLoginCalls,before);
     await cf.fill("fixture-new-password!");await submit.click();
     await page.getByText(failure?"비밀번호 변경 결과 미확인 · 자동 재시도하지 마세요. 관리자에게 문의하세요.":"비밀번호 변경 완료 · 로그아웃 후 새 비밀번호로 로그인하세요.",{exact:true}).waitFor();
     assert.equal(firstLoginCalls,before+1);assert(await submit.isDisabled());
     assert.equal(await pw.inputValue(),"");assert.equal(await cf.inputValue(),"");assert.equal(await page.locator("#map").count(),0);assert.equal(mapReads,0);
     assert(!(await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).includes("fixture-new-password!"));
     const reload=page.waitForEvent("load");await page.getByRole("button",{name:"로그인 취소"}).click();await reload;
     await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
    }
    console.log("PASS browser first-login password confirmation, no credential persistence, uncertain outcome and fresh login");
   }
   profileMode="linked";
  }
  await page.getByPlaceholder("아이디를 입력하세요").fill(secure?loginIdentifier:account.id);
  await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
  await page.getByRole("button",{name:"로그인",exact:true}).click();
  await page.locator("#map").waitFor();
  const marker=page.locator('#map [data-fixture-overlay="1"]').filter({hasText:/^1$/}).first();
  await marker.waitFor();
  await marker.dispatchEvent("click");
  const meterRow=page.locator('[data-amimap-meter-row="1"]').first();
  await meterRow.waitFor();
  assert((await meterRow.textContent()).includes("***"));
  assert(!(await meterRow.textContent()).includes(meter));
  assert.equal(await page.locator("[data-amimap-phone-button]").count(),0);
  await meterRow.dispatchEvent("click");
  await page.waitForFunction(m=>window.__copied.includes(m),meter);
  await page.getByTitle("클릭 시 모뎀MAC 복사").dispatchEvent("click");
  await page.waitForFunction(m=>window.__copied.includes(m),mac);
  const done=page.locator('[data-amimap-info="ON"]').getByRole("button",{name:"완료",exact:true});
  const deniedStatus=page.waitForEvent("dialog");await done.dispatchEvent("click");
  assert.match((await deniedStatus).message(),/작업 상태 저장 실패/);assert.equal(writes.length,0);assert(await done.isVisible());
  rejectStatus=false;emptyStatus=true;
  const emptyAck=page.waitForEvent("dialog");await done.dispatchEvent("click");
  assert.match((await emptyAck).message(),/작업 상태 저장을 확인하지 못했습니다/);assert.equal(writes.length,0);assert(await done.isVisible());
  emptyStatus=false;await done.dispatchEvent("click");
  await page.waitForFunction(()=>!document.querySelector('[data-amimap-info="ON"]'));
  assert(writes.some(r=>r.meter_id===meter&&r.status==="완료"&&r.lat===36));
  await page.getByRole("button",{name:"미좌표 1",exact:true}).click();
  await page.getByText("미좌표 목록 (1)",{exact:true}).waitFor();
  assert(await page.getByText(new RegExp(missing)).isVisible());
  rejectStatus=true;const noCoordDenied=page.waitForEvent("dialog");
  await page.getByRole("button",{name:"불",exact:true}).click();assert.match((await noCoordDenied).message(),/작업 상태 저장 실패/);assert.equal(writes.length,1);
  rejectStatus=false;await page.getByRole("button",{name:"불",exact:true}).click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="불"&&b.style.background==="red"));
  assert(writes.some(r=>r.meter_id===missing&&r.status==="불가"&&r.lat===null&&r.lng===null));
  await page.getByRole("button",{name:"닫기",exact:true}).click();
  // Exercise actual map add/edit/delete handlers, not the isolated RPC panel.
  const memoOn=page.getByRole("button",{name:"주소ON",exact:true});
  if(!(await memoOn.isVisible()))await page.getByRole("button",{name:"주소OFF",exact:true}).click();
  await page.getByRole("button",{name:"➕ 추가",exact:true}).click();
  await page.evaluate(()=>window.__fixtureMapClick());
  const pin=page.locator('[data-fixture-pin="1"]');
  await pin.waitFor();await pin.dispatchEvent("click");
  await page.getByPlaceholder("예: 누수 의심, 재방문 필요...").fill("fixture memo");
  await page.locator("#map").getByRole("button",{name:"저장",exact:true}).dispatchEvent("click");
  await page.getByText("fixture memo",{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll("[data-fixture-pin]").length===1);
  assert.equal(custom.size,1);
  await page.getByRole("button",{name:"✕ 추가 취소",exact:true}).click();
  await memoOn.click();await page.getByText("fixture memo",{exact:true}).waitFor({state:"hidden"});assert.equal(await pin.count(),1);
  await page.getByRole("button",{name:"주소OFF",exact:true}).click();await page.getByText("fixture memo",{exact:true}).waitFor();
  await pin.dispatchEvent("click");await page.getByText("임의 마커 편집",{exact:true}).waitFor();
  await page.getByPlaceholder("텍스트(비우면 라벨 숨김)").fill("fixture edited");
  await page.locator("#map").getByRole("button",{name:"저장",exact:true}).dispatchEvent("click");
  await page.getByText("fixture edited",{exact:true}).waitFor();
  if(secure){
   rejectMarker=true;
   await pin.dispatchEvent("click");await page.getByText("임의 마커 편집",{exact:true}).waitFor();
   await page.getByPlaceholder("텍스트(비우면 라벨 숨김)").fill("rejected memo");
   const denied=page.waitForEvent("dialog");await page.locator("#map").getByRole("button",{name:"저장",exact:true}).dispatchEvent("click");assert.equal((await denied).message(),"임의 마커 수정 실패");
   assert.equal(await page.getByText("rejected memo",{exact:true}).count(),0);
   await page.getByText("fixture edited",{exact:true}).waitFor();
   rejectMarker=false;
  }
  await pin.dispatchEvent("click");await page.getByText("임의 마커 편집",{exact:true}).waitFor();
  await page.locator("#map").getByRole("button",{name:"삭제",exact:true}).dispatchEvent("click");
  await pin.waitFor({state:"hidden"});
  assert.equal(custom.size,0);
  assert.equal(markerWrites.length,secure?4:3);
  console.log("PASS actual map custom marker create edit delete and address toggle");
  const on=page.getByRole("button",{name:"주소ON",exact:true}),off=page.getByRole("button",{name:"주소OFF",exact:true});
  if(await off.isVisible())await off.click();
  await on.waitFor();await on.click();await off.waitFor();
  await page.getByRole("button",{name:/필터/}).click();
  await page.getByText("계기 타입 필터",{exact:true}).waitFor();
  await page.getByText("통신방식 필터 (계기 타입별)",{exact:true}).waitFor();
  const comm=page.getByRole("checkbox",{name:"KS-PLC",exact:true});
  await comm.check();assert(await comm.isChecked());
  await comm.uncheck();assert(!(await comm.isChecked()));
  const verifyPersisted=async()=>{
   await page.locator("#map").waitFor();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('#map [data-fixture-overlay="1"]')).some(el=>el.textContent.trim()==="1"&&el.style.background==="green"));
   await page.getByRole("button",{name:"미좌표 1",exact:true}).click();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="불"&&b.style.background==="red"));
   await page.getByRole("button",{name:"닫기",exact:true}).click();
  };
  await page.reload();await verifyPersisted();
  if(secure){
   profileMode="reassigned";
   const readsBefore=mapReads;
   const reassignmentReload=page.waitForEvent("load");
   await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
   await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
   assert.equal(await page.locator("#map").count(),0);
   await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith("amimaper-auth-preview-v1")&&localStorage.getItem(k)?.includes("access_token")));
   assert.equal(mapReads,readsBefore);
   await reassignmentReload;
   assert.equal(await page.locator("#map").count(),0);
   console.log("PASS actual authenticated map clears on assignment change and completes reload");
   profileMode="linked";
   await page.getByPlaceholder("아이디를 입력하세요").fill(loginIdentifier);
   await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
   await page.getByRole("button",{name:"로그인",exact:true}).click();
   await verifyPersisted();
  }
  const logoutReload=secure?page.waitForEvent("load"):null;
  await page.getByRole("button",{name:"로그아웃",exact:true}).click();
  await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
  if(secure){
   await logoutReload;
   await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith("amimaper-auth-preview-v1")&&localStorage.getItem(k)?.includes("access_token")));
   assert.equal(legacyLogins,0);assert.equal(secureWrites,2);assert(logout>=1);
  }
  await page.getByPlaceholder("아이디를 입력하세요").fill(secure?loginIdentifier:account.id);
  await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
  await page.getByRole("button",{name:"로그인",exact:true}).click();await verifyPersisted();
  const finalLogoutReload=secure?page.waitForEvent("load"):null;
  await page.getByRole("button",{name:"로그아웃",exact:true}).click();
  await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
  if(secure)await finalLogoutReload;
  if(secure)await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith("amimaper-auth-preview-v1")&&localStorage.getItem(k)?.includes("access_token")));
  console.log("PASS status hotfix preserved in both auth modes: rejection, empty acknowledgment, reload and relogin");
  assert.deepEqual(errors,[]);
  // Fresh OFF-profile login: synthetic workbook only, never dial.
  await page.close();
  account.info="OFF";profileMode="linked";
  const phonePage=await context.newPage();phonePage.on("pageerror",e=>errors.push(e.message));phonePage.on("dialog",d=>d.accept());
  await phonePage.goto("http://127.0.0.1:4173");
  await phonePage.getByPlaceholder("아이디를 입력하세요").fill(secure?loginIdentifier:account.id);
  await phonePage.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
  await phonePage.getByRole("button",{name:"로그인",exact:true}).click();
  await phonePage.locator("#map").waitFor();
  const phoneMarker=phonePage.locator('#map [data-fixture-overlay="1"]').filter({hasText:/^1$/}).first();
  await phoneMarker.waitFor();await phoneMarker.dispatchEvent("click");
  const phoneButton=phonePage.getByRole("button",{name:"고객에게 전화 걸기"});
  await phoneButton.waitFor();
  await phonePage.waitForFunction(p=>document.querySelector('[data-amimap-phone-button="1"]')?.dataset.phone===p,phone);
  assert.equal(await phoneButton.getAttribute("title"),"전화 걸기: "+phone);
  if(secure){
   profileMode="reassigned";
   const blocked=phonePage.waitForEvent("dialog");
   await phoneButton.dispatchEvent("click");
   assert.equal((await blocked).message(),"인증 또는 연락처 조회 권한을 확인할 수 없습니다.");
   assert.equal(await phoneButton.getAttribute("data-phone"),"");
   profileMode="linked";
  }
  if(secure){
   const phoneLogoutReload=phonePage.waitForEvent("load");
   await phonePage.getByRole("button",{name:"로그아웃",exact:true}).click();
   await phoneLogoutReload;
   await phonePage.getByRole("button",{name:"로그인",exact:true}).waitFor();
   await phonePage.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith("amimaper-auth-preview-v1")&&localStorage.getItem(k)?.includes("access_token")));
   await phonePage.close();profileMode="adminReadOnly";
   const adminPage=await context.newPage();adminPage.on("pageerror",e=>errors.push(e.message));adminPage.on("dialog",d=>d.accept());
   await adminPage.goto("http://127.0.0.1:4173");
   await adminPage.getByPlaceholder("아이디를 입력하세요").fill(loginIdentifier);
   await adminPage.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
   await adminPage.getByRole("button",{name:"로그인",exact:true}).click();
   if(loginGateMode){
    await adminPage.getByRole("heading",{name:"관리자 OTP 인증"}).waitFor();
    assert.equal(await adminPage.locator("#map").count(),0);assert.equal(adminLocationReads,0);
    await adminPage.getByLabel("로그인 OTP 코드").fill("000000");
    await adminPage.getByRole("button",{name:"OTP 인증 후 로그인"}).click();
    await adminPage.getByText("OTP 인증 실패 · 다시 입력해주세요.",{exact:true}).waitFor();
    assert.equal(await adminPage.getByLabel("로그인 OTP 코드").inputValue(),"");
    assert.equal(await adminPage.locator("#map").count(),0);
    await adminPage.reload();
    await adminPage.getByRole("heading",{name:"관리자 OTP 인증"}).waitFor();
    await adminPage.getByLabel("로그인 OTP 코드").fill("123456");
    await adminPage.getByRole("button",{name:"OTP 인증 후 로그인"}).click();
   }
   await adminPage.getByText("fixture-location-worker",{exact:true}).waitFor();
   assert(adminLocationReads>0);
   assert(await adminPage.getByRole("button",{name:"➕ 추가",exact:true}).isDisabled());
   await adminPage.getByRole("button",{name:/관리자 페이지/}).click();
   await adminPage.getByText("fixture-managed-worker",{exact:true}).waitFor();
   await adminPage.getByText("파일 목록",{exact:true}).waitFor();
   assert(await adminPage.getByRole("button",{name:"엑셀 업로드 시작"}).isDisabled());
   const assignment=adminPage.getByLabel("파일 배정 fixture-managed-worker");
   if(!loginGateMode){
   assert(await adminPage.getByRole("button",{name:"상세 편집"}).isDisabled());
   assert(await assignment.isDisabled());
   await adminPage.getByText("인증 앱의 6자리 코드를 입력하세요.",{exact:true}).waitFor({timeout:15000}).catch(async e=>{throw Error("MFA setup state: "+(await adminPage.getByRole("status").allTextContents()).join(" | ")+"; "+e.message);});
   await adminPage.getByLabel("MFA 인증 코드").fill("000000");
   await adminPage.getByRole("button",{name:"파일 배정 MFA 인증"}).click();
   await adminPage.getByText("MFA 인증 실패",{exact:true}).waitFor();assert(await assignment.isDisabled());
   await adminPage.getByLabel("MFA 인증 코드").fill("123456");
   await adminPage.getByRole("button",{name:"파일 배정 MFA 인증"}).click();
   await adminPage.getByText("파일 배정 인증 완료",{exact:true}).waitFor();
   }else{
    await adminPage.getByText("파일 배정 인증 완료",{exact:true}).waitFor();
    assert(!(await assignment.isDisabled()));
    console.log("PASS browser pre-map OTP denial, retry, reload and pending-account gates");
   }
   await adminPage.locator("#admin-upload-input").setInputFiles({name:"stage-fixture.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:workbook});
   await adminPage.getByRole("button",{name:"엑셀 임시 업로드",exact:true}).click();
   await adminPage.getByText(/임시 업로드 완료 · 가공 및 배정 대기/).waitFor();
   assert.equal(stageCalls,1);assert.equal(stageUploads,1);assert.equal(stageConfirms,1);assert(await adminPage.getByRole("button",{name:"엑셀 업로드 시작",exact:true}).isDisabled());
   await adminPage.getByRole("button",{name:"가공 진행률 조회",exact:true}).click();
   await adminPage.getByText("주소 처리 35/371건 · 가공 중",{exact:true}).waitFor();
   const stageIdInput=adminPage.getByLabel("업로드 작업 ID",{exact:true});const stageId=await stageIdInput.inputValue();
   await stageIdInput.fill("70000000-0000-0000-0000-000000000099");await adminPage.getByRole("button",{name:"가공 진행률 조회",exact:true}).click();
   await adminPage.getByText("가공 진행률을 확인할 수 없습니다. 작업 ID와 인증 상태를 확인하세요.",{exact:true}).waitFor();
   assert.equal(await adminPage.getByText("주소 처리 35/371건 · 가공 중",{exact:true}).count(),0);
   await stageIdInput.fill(stageId);
   console.log("PASS actual administrator isolated upload stage without legacy processing");
   console.log("PASS actual administrator read-only upload progress and denied result clearing");
   await adminPage.getByRole("button",{name:"상세 편집"}).click();
   await adminPage.getByText("사용자 편집",{exact:true}).waitFor();
   assert(await adminPage.getByLabel("아이디",{exact:true}).isDisabled());
   assert.equal(await adminPage.getByLabel("비밀번호",{exact:true}).count(),0);
   const newPassword=adminPage.getByLabel("새 비밀번호",{exact:true}),confirmPassword=adminPage.getByLabel("새 비밀번호 확인",{exact:true});
   await newPassword.fill("fixture-only-password");await confirmPassword.fill("different-password");
   const resetButton=adminPage.getByRole("button",{name:"비밀번호 재설정",exact:true});
   await resetButton.click();await adminPage.getByText("새 비밀번호 16~128자 및 확인값을 확인하세요.",{exact:true}).waitFor();assert.equal(resetCalls,0);
   await confirmPassword.fill("fixture-only-password");await resetButton.click();
   await adminPage.getByText("재설정 결과 미확인 · 작업 ID로 상태를 조회하세요. 자동 재시도하지 마세요.",{exact:true}).waitFor();
   assert.equal(resetCalls,1);assert.equal(await newPassword.inputValue(),"");assert.equal(await confirmPassword.inputValue(),"");assert(await resetButton.isDisabled());
   await adminPage.getByRole("button",{name:"닫기",exact:true}).click();
   assert.equal(await adminPage.getByLabel("재설정 작업 ID",{exact:true}).inputValue(),lastResetOp);
   await adminPage.getByRole("button",{name:"재설정 상태 조회"}).click();await adminPage.getByText("재설정 확인 필요 · 관리자 검토 중",{exact:true}).waitFor();
   resetOutcome="completed";await adminPage.getByRole("button",{name:"재설정 상태 조회"}).click();await adminPage.getByText("재설정 완료 확인",{exact:true}).waitFor();assert.equal(resetCalls,1);assert.equal(resetStatusCalls,2);
   assert(!(await adminPage.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).includes("fixture-only-password"));
   console.log("PASS actual administrator password reset confirmation, uncertain outcome, status lookup and credential clearing");
   await adminPage.getByRole("button",{name:"상세 편집"}).click();await adminPage.getByText("사용자 편집",{exact:true}).waitFor();
   await adminPage.getByLabel("역할",{exact:true}).selectOption("계기작업자");
   await adminPage.getByLabel("조",{exact:true}).fill("7");
   await adminPage.getByRole("button",{name:"저장",exact:true}).click();
   await adminPage.getByText("사용자 정보 수정 완료",{exact:true}).waitFor();
   assert.equal(profileEdits,1);assert.equal(managedProfile.Group,7);assert.equal(managedProfile.worker_type,"계기작업자");
   console.log("PASS actual administrator profile edit without password or ID write");
   await assignment.selectOption("EMPTY");
   await adminPage.getByText("파일 배정 완료",{exact:true}).waitFor();
   assert.equal(managedFile,"");assert.equal(assignmentCalls,1);
   rejectAssignment=true;await assignment.selectOption("fixture.xlsx");
   await adminPage.getByText("파일 배정 실패 · 인증 및 최신 배정 상태를 확인하세요.",{exact:true}).waitFor();
   assert.equal(managedFile,"");assert.equal(assignmentCalls,2);assert(await assignment.isDisabled());
   console.log("PASS actual admin MFA unlock and assignment denial");
   await adminPage.getByRole("button",{name:"지도로 돌아가기"}).click();
   await adminPage.getByText("fixture-location-worker",{exact:true}).waitFor();
   console.log("PASS actual authenticated read-only admin map and console");
  }
  assert.deepEqual(errors,[]);
  console.log("PASS actual map contact privacy and phone lookup"+(secure?" with changed-profile denial":""));
  console.log("PASS actual "+(secure?"authenticated":"legacy")+" map login, masked clipboard, MAC copy, status writes, no-coordinate list, filter controls and reload");
  if(legacyIdMode)console.log("PASS username-compatible map browser flow and exact Auth alias request");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
