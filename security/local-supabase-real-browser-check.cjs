// Real browser + disposable Auth/REST/Storage + first-login HTTP.
// Only the external Kakao SDK is simulated. No hosted credentials or data.
const assert=require("node:assert/strict");
const {randomBytes,randomUUID}=require("node:crypto");
const {spawn,spawnSync}=require("node:child_process");
const {join}=require("node:path");
const {createClient}=require("@supabase/supabase-js");
const {chromium}=require("playwright");
const {createFirstLoginServer}=require("./auth-first-login-http-local.cjs");
const {provisionLocalWorker}=require("./auth-provision-local-candidate.cjs");
const app="http://127.0.0.1:4173",httpOrigin="http://127.0.0.1:54325";
async function checkRealBrowser({api,anonKey,service,admin,sql,expect,options,totp}){
 assert.equal(process.env.AMIMAPER_ISOLATED_STACK_TEST,"true");
 assert.equal(api,"http://127.0.0.1:54321");
 const {legacyIdPreviewEmail,signInWithLegacyIdPreview}=await import("../src/auth-login-id.js");
 const workerId="fixture-browser-worker",adminId="fixture-browser-admin",ids=[workerId,adminId];
 const q=v=>"'"+String(v).replace(/'/g,"''")+"'";
 const names=ids.map(q).join(",");
 const baseline=sql("SELECT count(*) FROM amimaper_private.auth_links;");
 const tmp=createClient(api,anonKey,options);
 const http=createFirstLoginServer({api,anonKey,service});
 const root=join(__dirname,"..");
 let browser,preview;
 const env={...process.env,VITE_SUPABASE_URL:api,VITE_SUPABASE_KEY:anonKey,VITE_KAKAO_JAVASCRIPT_KEY:"dummy-isolated-key",VITE_AMIMAPER_AUTH_PREVIEW:"true",VITE_AMIMAPER_WORK_RPC_PREVIEW:"true",VITE_AMIMAPER_AUTH_MAP_PREVIEW:"true",VITE_AMIMAPER_LEGACY_ID_PREVIEW:"true",VITE_AMIMAPER_LOGIN_GATE_PREVIEW:"true",VITE_AMIMAPER_AUTH_ADMIN_PREVIEW:"true",VITE_AMIMAPER_PASSWORD_RESET_PREVIEW:"true",VITE_AMIMAPER_UPLOAD_STAGE_PREVIEW:"true"};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const newPassword=()=>"Browser-"+randomBytes(20).toString("hex")+"!a9";
 async function contextFor(){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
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

  await context.route("**/*",route=>{
   const u=new URL(route.request().url());
   return [app,api,httpOrigin].includes(u.origin)?route.continue():route.abort();
  });
  const page=await context.newPage();page.setDefaultTimeout(20000);
  const errors=[];page.on("pageerror",()=>errors.push("browser error"));page.on("dialog",d=>d.accept());
  let businessRequests=0;
  page.on("request",req=>{
   const u=new URL(req.url());
   if(u.origin===api&&(u.pathname.startsWith("/storage/v1/")||
   (u.pathname.startsWith("/rest/v1/")&&!u.pathname.endsWith("/amimaper_login_gate"))))businessRequests++;
  });
  await page.goto(app);
  return {context,page,errors,reads:()=>businessRequests};
 }
 async function login(page,id,pw){
  await page.getByPlaceholder("아이디를 입력하세요").fill(id);
  await page.getByPlaceholder("비밀번호를 입력하세요").fill(pw);
  await page.getByRole("button",{name:"로그인",exact:true}).click();
 }
 async function otp(page,secret){
  await page.getByLabel("로그인 OTP 코드").waitFor();
  if(Date.now()%30000>26000)await wait(31000-Date.now()%30000);
  await page.getByLabel("로그인 OTP 코드").fill(totp(secret));
  await page.getByRole("button",{name:"OTP 인증 후 로그인"}).click();
 }
 async function cancel(page){
  const loaded=page.waitForEvent("load");
  await page.getByRole("button",{name:"로그인 취소"}).click();await loaded;
  await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
 }
 async function change(page,pw){
  await page.getByRole("heading",{name:"최초 비밀번호 변경 필요"}).waitFor();
  assert.equal(await page.locator("#map").count(),0);
  await page.getByLabel("최초 로그인 새 비밀번호",{exact:true}).fill(pw);
  await page.getByLabel("최초 로그인 새 비밀번호 확인",{exact:true}).fill(pw);
  const response=page.waitForResponse(r=>r.url()===httpOrigin+"/first-login"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"최초 비밀번호 변경",exact:true}).click();
  assert.equal((await response).status(),200);
  await page.getByText("비밀번호 변경 완료 · 로그아웃 후 새 비밀번호로 로그인하세요.",{exact:true}).waitFor();
  assert.equal(await page.locator("#map").count(),0);
  assert(!(await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).includes(pw));
  await cancel(page);
 }
 try{
  const built=spawnSync("npm",["run","build"],{cwd:root,env,stdio:"ignore",timeout:180000});
  assert.equal(built.status,0,"Real Auth browser build failed");
  preview=spawn(process.execPath,[join(root,"node_modules/vite/bin/vite.js"),"preview","--config","vite.config.performance.js","--host","127.0.0.1","--port","4173","--strictPort"],{cwd:root,env,stdio:"ignore"});
  let ready=false;
  for(let i=0;i<80;i++){
   if(preview.exitCode!==null)break;
   try{if((await fetch(app,{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}}catch{}
   await wait(250);
  }
  assert(ready,"Real Auth browser preview unavailable");
  await new Promise((resolve,reject)=>{http.once("error",reject);http.listen(54325,"127.0.0.1",resolve);});
  browser=await chromium.launch({headless:true});
  sql("INSERT INTO public.users(id,data_file,worker_type,can_view_others,info,password) VALUES("+q(workerId)+",'old.xlsx','모뎀작업자',false,'OFF','browser-fixture'),("+q(adminId)+",'','관리자',false,'OFF','browser-fixture');");
  const issued=await provisionLocalWorker({api,caller:admin,service},{target:workerId,operationId:randomUUID()});
  const workerInitial=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:issued.operationId,authId:issued.authId,target:workerId,password:issued.password,purpose:"worker_provision"});
  const workerPw=newPassword(),w=await contextFor();
  try{
   await login(w.page,workerId,workerInitial);
   await w.page.getByRole("heading",{name:"최초 비밀번호 변경 필요"}).waitFor();
   assert.equal(w.reads(),0);
   await w.page.reload();await w.page.getByRole("heading",{name:"최초 비밀번호 변경 필요"}).waitFor();
   assert.equal(w.reads(),0);
   await change(w.page,workerPw);
   assert.equal(w.reads(),0);
   const file=w.page.waitForResponse(r=>r.url().includes("/storage/v1/object/")&&r.url().endsWith("/old.xlsx")&&r.request().method()==="GET");
   const cache=w.page.waitForResponse(r=>r.url().includes("/storage/v1/object/")&&r.url().endsWith("/geoCache_old.xlsx.json")&&r.request().method()==="GET");
   await login(w.page,workerId,workerPw);
   assert.equal((await file).status(),200);assert.equal((await cache).status(),200);
   await w.page.locator("#map").waitFor();
   assert(w.reads()>0);assert.deepEqual(w.errors,[]);
   assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_jobs WHERE auth_user_id="+q(issued.authId)+" AND completed_at IS NOT NULL;"),"1");
   const reload=w.page.waitForEvent("load");await w.page.getByRole("button",{name:"로그아웃",exact:true}).click();await reload;
   await w.page.getByRole("button",{name:"로그인",exact:true}).waitFor();
   console.log("PASS real mobile browser worker initial login, HTTP password change, fresh session, assigned workbook and GeoCache download, map and logout");
  }finally{await w.context.close();}
  const operation=randomUUID(),alias=await legacyIdPreviewEmail(adminId),initial=randomBytes(24).toString("hex");
  assert.equal(sql("SET amimaper.reviewed_cutover='approved-isolated-test'; SELECT amimaper_private.reserve_admin_enrollment("+q(adminId)+","+q(operation)+");"),alias);
  assert.equal(expect(await admin.rpc("amimaper_approve_admin_enrollment",{p_operation:operation})),true);
  const created=expect(await service.auth.admin.createUser({email:alias,password:initial,email_confirm:true,app_metadata:{amimaper_admin_enrollment_operation:operation}})).user;
  const delivered=await require("./local-supabase-audited-admin-handoff-check.cjs").auditedAdminDelivery({api,sql,operationId:operation,authId:created.id,target:adminId,password:initial,purpose:"admin_enrollment"});
  expect(await signInWithLegacyIdPreview(tmp,adminId,delivered));
  const factor=expect(await tmp.auth.mfa.enroll({factorType:"totp",friendlyName:"real-browser-fixture"}));
  if(Date.now()%30000>26000)await wait(31000-Date.now()%30000);
  expect(await tmp.auth.mfa.challengeAndVerify({factorId:factor.id,code:totp(factor.totp.secret)}));
  assert.equal(expect(await tmp.rpc("amimaper_confirm_admin_enrollment",{p_operation:operation})),true);
  expect(await tmp.auth.signOut({scope:"local"}));
  const newAdminPw=newPassword(),a=await contextFor();
  try{
   await login(a.page,adminId,delivered);
   await a.page.getByRole("heading",{name:"관리자 OTP 인증"}).waitFor();
   assert.equal(a.reads(),0);
   await otp(a.page,factor.totp.secret);
   await a.page.getByRole("heading",{name:"최초 비밀번호 변경 필요"}).waitFor();
   assert.equal(a.reads(),0);
   await change(a.page,newAdminPw);
   assert.equal(a.reads(),0);
   await login(a.page,adminId,newAdminPw);
   await a.page.getByRole("heading",{name:"관리자 OTP 인증"}).waitFor();
   assert.equal(a.reads(),0);
   const locations=a.page.waitForResponse(r=>r.url().endsWith("/rest/v1/rpc/amimaper_admin_locations")&&r.request().method()==="POST");
   await otp(a.page,factor.totp.secret);
   assert.equal((await locations).status(),200);
   await a.page.locator("#map").waitFor();
   assert(a.reads()>0);assert.deepEqual(a.errors,[]);
   assert.equal(sql("SELECT count(*) FROM amimaper_private.first_login_jobs WHERE auth_user_id="+q(created.id)+" AND completed_at IS NOT NULL;"),"1");
   const reload=a.page.waitForEvent("load");await a.page.getByRole("button",{name:"로그아웃",exact:true}).click();await reload;
   await a.page.getByRole("button",{name:"로그인",exact:true}).waitFor();
   console.log("PASS real mobile browser administrator OTP before initial change, HTTP password change, fresh OTP and actual administrator location RPC");
  }finally{await a.context.close();}
 }finally{
  if(browser)await browser.close();
  if(http.listening){http.closeAllConnections();await new Promise(resolve=>http.close(resolve));}
  if(preview&&preview.exitCode===null){preview.kill();await new Promise(resolve=>preview.once("exit",resolve));}
  await tmp.auth.signOut({scope:"local"});
  sql("DELETE FROM public.users WHERE id IN ("+names+"); DELETE FROM amimaper_private.auth_provision_jobs WHERE target_id IN ("+names+"); DELETE FROM amimaper_private.auth_admin_enrollment WHERE target_id IN ("+names+"); DELETE FROM amimaper_private.credential_handoff_journal WHERE target_id IN ("+names+");");
  for(const id of ids){const authId=sql("SELECT id FROM auth.users WHERE email="+q(await legacyIdPreviewEmail(id))+";");if(authId)expect(await service.auth.admin.deleteUser(authId));}
  assert.equal(sql("SELECT count(*) FROM amimaper_private.auth_links;"),baseline);
 }
}
module.exports={checkRealBrowser};
