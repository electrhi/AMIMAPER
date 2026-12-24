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
  const writes=[],statuses=new Map();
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
     const body=req.postDataJSON();for(const row of body){assert.equal(row.data_file,account.data_file);assert.equal(row.user_id,account.id);writes.push(row);statuses.set(row.meter_id,row);}
     return reply(201,body.map(({meter_id})=>({meter_id})));
    }
    assert.equal(u.searchParams.get("data_file"),"eq."+account.data_file);
    return reply(200,[...statuses.values()].map((row,i)=>({...row,id:i+1})));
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
  await page.locator('[data-amimap-info="ON"]').getByRole("button",{name:"완료",exact:true}).dispatchEvent("click");
  await page.waitForFunction(()=>!document.querySelector('[data-amimap-info="ON"]'));
  assert(writes.some(r=>r.meter_id===meter&&r.status==="완료"&&r.lat===36));
  await page.getByRole("button",{name:"미좌표 1",exact:true}).click();
  await page.getByText("미좌표 목록 (1)",{exact:true}).waitFor();
  assert(await page.getByText(new RegExp(missing)).isVisible());
  await page.getByRole("button",{name:"완",exact:true}).click();
  await page.waitForTimeout(300);
  assert(writes.some(r=>r.meter_id===missing&&r.status==="완료"&&r.lat===null&&r.lng===null));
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
  await page.reload();await page.locator("#map").waitFor();
  await page.getByRole("button",{name:"로그아웃",exact:true}).click();
  await page.getByRole("button",{name:"로그인",exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS actual legacy map login, masked clipboard, MAC copy, status writes, no-coordinate list, filter controls and reload");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
