const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const XLSX = require("xlsx");
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  const meter="00012345678",missing="00012345679",mac="AABBCC112233";
  const rows=[{"계기번호":meter,"주소":"가상시 테스트동 1","도로명주소":"가상도로 1","모뎀MAC":mac,"M/S":"M","통신방식":"KS-PLC","리스트번호":"1",lat:36,lng:127},{"계기번호":missing,"주소":"미좌표시 별개동 900","통신방식":"LTE","리스트번호":"2"}];
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),"fixture");
  const workbook=XLSX.write(book,{bookType:"xlsx",type:"buffer"});
  const account={id:"fixture-worker",password:"fixture-password",data_file:"fixture.xlsx",worker_type:"개통",info:"ON",can_view_others:false};
  const writes=[],statuses=new Map(),reads=[];let rejectWrite=true,rejectRead=false;
  statuses.set("decoy",{meter_id:"decoy",data_file:account.data_file,status:"완료",updated_at:"2026-01-01T00:00:00Z"});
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
   class Marker{constructor(o){this.position=o.position;}setMap(){}getPosition(){return this.position;}setPosition(p){this.position=p;}setDraggable(){}}
   window.kakao={maps:{Map:MapStub,LatLng,CustomOverlay:Overlay,Marker,MapTypeId:{ROADMAP:1,HYBRID:2},event:{addListener(){},removeListener(){}},services:{Status:{OK:"OK"},Geocoder:class{coord2Address(a,b,cb){cb([],"ZERO_RESULT");}addressSearch(a,cb){cb([],"ZERO_RESULT");}}}}};
  });
  await context.route("**/*",async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin==="http://127.0.0.1:4173")return route.continue();
   if(u.origin!=="http://127.0.0.1:54321")return route.abort();
   const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"};
   const reply=(status,body)=>route.fulfill({status,headers,contentType:"application/json",body:JSON.stringify(body)});
   if(req.method()==="OPTIONS")return reply(200,{});
   if(u.pathname==="/rest/v1/users"){
    assert.equal(u.searchParams.get("id"),"eq."+account.id);
    return reply(200,req.headers().accept?.includes("vnd.pgrst.object")?account:[account]);
   }
   if(u.pathname==="/rest/v1/meters"){
    if(req.method()==="POST"){
     if(rejectWrite)return reply(409,{code:"23505",message:"duplicate key value violates unique constraint meters_unique_idx"});
     const body=req.postDataJSON();for(const row of body){assert.equal(row.data_file,account.data_file);assert.equal(row.user_id,account.id);writes.push(row);statuses.set(row.meter_id,row);}
     return reply(201,body.map(({meter_id,status,updated_at})=>({meter_id,status,updated_at})));
    }
    assert.equal(u.searchParams.get("data_file"),"eq."+account.data_file);
    const filter=u.searchParams.get("meter_id");reads.push({filter,gt:u.searchParams.get("id")});
    if(rejectRead&&filter)return reply(500,{message:"fixture status read failed"});
    const all=[...statuses.values()].map((row,i)=>({...row,id:i+1})).filter(row=>!filter||filter.slice(4,-1).split(",").map(s=>s.replace(/^"|"$/g,"")).includes(row.meter_id));
    const after=Number((u.searchParams.get("id")||"gt.0").slice(3));
    const filtered=all.filter(row=>row.id>after);const batch=filtered.slice(0,1);
    return route.fulfill({status:200,headers:{...headers,"access-control-expose-headers":"content-range","content-range":batch.length?`0-0/${filtered.length}`:`*/${filtered.length}`},contentType:"application/json",body:JSON.stringify(batch)});
   }
   if(u.pathname.includes("/storage/v1/object/")&&u.pathname.endsWith("/fixture.xlsx"))return route.fulfill({status:200,headers,contentType:"application/octet-stream",body:workbook});
   if(u.pathname.includes("/storage/v1/object/")&&u.pathname.endsWith("/geoCache_fixture.xlsx.json"))return reply(200,{"가상시 테스트동 1":{lat:36,lng:127},"완전히다른주소":{lat:37,lng:128}});
   return reply(200,[]);
  });
  const page=await context.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));page.on("dialog",d=>d.accept());
  await page.goto("http://127.0.0.1:4173");
  await page.getByPlaceholder("아이디를 입력하세요").fill(account.id);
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
  await meterRow.dispatchEvent("click");
  await page.waitForFunction(m=>window.__copied.includes(m),meter);
  await page.getByTitle("클릭 시 모뎀MAC 복사").dispatchEvent("click");
  await page.waitForFunction(m=>window.__copied.includes(m),mac);
  const done=page.locator('[data-amimap-info="ON"]').getByRole("button",{name:"완료",exact:true});
  const denied=page.waitForEvent("dialog");await done.dispatchEvent("click");
  assert.match((await denied).message(),/작업 상태 저장 실패/);assert.equal(writes.length,0);
  assert(await done.isVisible());
  rejectWrite=false;await done.dispatchEvent("click");
  await page.waitForFunction(()=>!document.querySelector('[data-amimap-info="ON"]'));
  assert(writes.some(r=>r.meter_id===meter&&r.status==="완료"&&r.lat===36));
  // A coworker changes the persisted state; clicking must use current scoped DB data.
  const saved=statuses.get(meter);
  statuses.set(meter,{...saved,status:"불가",updated_at:new Date(Date.now()+1000).toISOString()});
  await marker.dispatchEvent("click");
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('#map [data-fixture-overlay="1"]')).some(el=>el.textContent.trim()==="1"&&el.style.background==="red"));
  await page.locator('[data-amimap-info="ON"]').getByRole("button",{name:"✕",exact:true}).dispatchEvent("click");
  rejectRead=true;const readDenied=page.waitForEvent("dialog");await marker.dispatchEvent("click");assert.match((await readDenied).message(),/마커 상태를 조회할 수 없습니다/);rejectRead=false;
  statuses.set(meter,{...saved,updated_at:new Date(Date.now()+2000).toISOString()});
  await page.getByRole("button",{name:"미좌표 1",exact:true}).click();
  await page.getByText("미좌표 목록 (1)",{exact:true}).waitFor();
  assert(await page.getByText(new RegExp(missing)).isVisible());
  rejectWrite=true;
  const deniedNoCoord=page.waitForEvent("dialog");await page.getByRole("button",{name:"불",exact:true}).click();
  assert.match((await deniedNoCoord).message(),/작업 상태 저장 실패/);assert.equal(writes.length,1);
  rejectWrite=false;await page.getByRole("button",{name:"불",exact:true}).click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="불"&&b.style.background==="red"));
  assert(writes.some(r=>r.meter_id===missing&&r.status==="불가"&&r.lat===null&&r.lng===null));
  await page.getByRole("button",{name:"닫기",exact:true}).click();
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
  await page.getByRole("button",{name:"로그아웃",exact:true}).click();
  await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
  await page.getByPlaceholder("아이디를 입력하세요").fill(account.id);
  await page.getByPlaceholder("비밀번호를 입력하세요").fill(account.password);
  await page.getByRole("button",{name:"로그인",exact:true}).click();await verifyPersisted();
  assert(reads.some(r=>r.gt));assert(reads.some(r=>r.filter?.includes(meter)));assert(!reads.some(r=>r.filter?.includes("decoy")));
  console.log("PASS capped pagination, scoped marker reads, fresh coworker status, visible read error");
  console.log("PASS status conflict warning and completed/unavailable persistence after reload and relogin");
  assert.deepEqual(errors,[]);
  console.log("PASS actual legacy map login, masked clipboard, MAC copy, status writes, no-coordinate list, filter controls and reload");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
