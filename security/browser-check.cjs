const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
 const preview = process.env.VITE_AMIMAPER_AUTH_PREVIEW === "true";
 const browser = await chromium.launch({headless:true});
 try {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  let tokens=0, legacy=0, logout=0, reject=true, denyRpc=false, directWrites=0, profileMode='linked', mapReads=0;
  const rpcCalls=[];
  const user={id:"12345678-1234-4234-8234-123456789abc",aud:"authenticated",role:"authenticated",email:"preview@example.invalid",app_metadata:{},user_metadata:{},created_at:"2026-01-01T00:00:00Z"};
  const jwt=["eyJhbGciOiJIUzI1NiJ9",Buffer.from(JSON.stringify({sub:user.id,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"dummy"].join(".");
  await context.route("**/*",async route=>{
   const u=new URL(route.request().url());
   if(u.origin==="http://127.0.0.1:4173") return route.continue();
   if(u.origin!=="http://127.0.0.1:54321") return route.abort();
   const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"};
   const reply=(status,body)=>route.fulfill({status,headers,contentType:"application/json",body:JSON.stringify(body)});
   if(route.request().method()==="OPTIONS") return reply(200,{});
   if(u.pathname==="/auth/v1/token"){tokens++;return reject?reply(400,{code:400,error_code:"invalid_credentials",msg:"Invalid login credentials"}):reply(200,{access_token:jwt,refresh_token:"mock-refresh",token_type:"bearer",expires_in:3600,user});}
   if(u.pathname==="/auth/v1/user") return reply(200,user);
   if(u.pathname==="/auth/v1/logout"){logout++;return reply(200,{});}
   if(u.pathname==="/rest/v1/rpc/amimaper_auth_profile"){assert.equal(route.request().headers().authorization,"Bearer "+jwt);return profileMode==="denied"?reply(403,{code:"42501",message:"Denied"}):reply(200,profileMode==="unlinked"?[]:[{id:"fixture",data_file:"assigned.xlsx",worker_type:"모뎀작업자"}]);}
   if(u.pathname==="/rest/v1/meters" && route.request().method()==="GET"){mapReads++;assert.equal(route.request().headers().authorization,"Bearer "+jwt);assert.equal(u.searchParams.get("data_file"),"eq.assigned.xlsx");return reply(200,[{meter_id:"001"}]);}
   if(u.pathname==="/storage/v1/object/authenticated/excels/assigned.xlsx" || u.pathname==="/storage/v1/object/excels/assigned.xlsx"){mapReads++;assert.equal(route.request().headers().authorization,"Bearer "+jwt);return route.fulfill({status:200,headers,contentType:"application/octet-stream",body:"fixture"});}
   if(u.pathname.startsWith("/rest/v1/rpc/")){rpcCalls.push({name:u.pathname.split("/").pop(),body:route.request().postDataJSON()});return denyRpc?reply(403,{code:"42501",message:"Denied"}):reply(200,[]);}
   if(u.pathname.startsWith("/rest/v1/") && ["POST","PATCH","DELETE"].includes(route.request().method()))directWrites++;
   if(u.pathname==="/rest/v1/users"){legacy++;return reply(406,{code:"PGRST116",message:"No rows"});}
   return reply(200,[]);
  });
  const page=await context.newPage();
  page.on("dialog",d=>d.accept());
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:4173");
  const login=page.getByRole("button",{name:"로그인",exact:true});
  await login.waitFor();
  assert(await page.getByText("계량기 지도 로그인",{exact:true}).isVisible());
  assert(await page.locator('input[type=password]').isVisible());
  const box=await login.boundingBox();assert(box.x>=0 && box.x+box.width<=390);
  await page.getByPlaceholder("아이디를 입력하세요").fill(user.email);
  await page.getByPlaceholder("비밀번호를 입력하세요").fill("wrong-password");
  await login.click();
  await page.waitForFunction(()=>true);
  if(preview){
   await page.waitForTimeout(700);
   assert.equal(tokens,1);assert.equal(legacy,0);
   assert(await login.isVisible());
   reject=false;
   await page.getByPlaceholder("비밀번호를 입력하세요").fill("synthetic-password");
   await login.click();
   await page.getByText("인증 확인 완료. 업무 데이터 접근은 차단되어 있습니다.").waitFor();
   if(process.env.VITE_AMIMAPER_WORK_RPC_PREVIEW==="true"){
    const panel=page.getByRole("group",{name:"격리 업무 RPC 테스트"});
    await panel.waitFor();
    for(const name of ["테스트 상태 저장","테스트 마커 저장","테스트 마커 삭제","테스트 위치 조회"]){
     await panel.getByRole("button",{name,exact:true}).click();
     await panel.getByText("RPC 처리 완료",{exact:true}).waitFor();
    }
    assert.deepEqual(rpcCalls.map(c=>c.name),["amimaper_save_status","amimaper_marker_write","amimaper_marker_delete","amimaper_admin_locations"]);
    assert.equal(rpcCalls[0].body.p_rows[0].lat,36);
    await panel.getByLabel("미좌표").check();
    await panel.getByRole("button",{name:"테스트 상태 저장"}).click();
    await panel.getByText("RPC 처리 완료",{exact:true}).waitFor();
    assert.equal(rpcCalls[4].body.p_no_coord,true);assert.equal(rpcCalls[4].body.p_rows[0].lat,null);
    denyRpc=true;
    await panel.getByRole("button",{name:"테스트 상태 저장"}).click();
    await panel.getByText("RPC 처리 실패 (기존 DB 요청으로 전환하지 않음)",{exact:true}).waitFor();
    assert.equal(directWrites,0);assert.equal(rpcCalls.length,6);
    await panel.getByRole("button",{name:"할당 프로필 확인"}).click();
    await panel.getByText("프로필 확인 완료",{exact:true}).waitFor();
    assert.equal(await panel.getByLabel("파일",{exact:true}).inputValue(),"assigned.xlsx");
    await panel.getByRole("button",{name:"할당 계기 조회"}).click();
    await panel.getByText("계기 조회 완료: 1",{exact:true}).waitFor();
    await panel.getByRole("button",{name:"할당 엑셀 확인"}).click();
    await panel.getByText("엑셀 다운로드 확인: 7 bytes",{exact:true}).waitFor();
    assert.equal(mapReads,2);
    for(const mode of ["unlinked","denied"]){
     profileMode=mode;
     for(const name of ["할당 프로필 확인","할당 계기 조회","할당 엑셀 확인"]){
      await panel.getByRole("button",{name,exact:true}).click();
      await panel.getByText("RPC 처리 실패 (기존 DB 요청으로 전환하지 않음)",{exact:true}).waitFor();
      await panel.getByRole("button",{name,exact:true}).waitFor({state:"visible"});
      assert.equal(mapReads,2);assert.equal(legacy,0);
     }
    }
    console.log("PASS browser unlinked and denied profiles block map reads");
    console.log("PASS browser authenticated assigned reads");
    console.log("PASS browser work RPC buttons and no fallback");
   }
   await page.reload();
   await page.getByText("인증 확인 완료. 업무 데이터 접근은 차단되어 있습니다.").waitFor();
   await page.getByRole("button",{name:"로그아웃",exact:true}).click();
   await login.waitFor();assert.equal(logout,1);
   await page.reload();await login.waitFor();assert.equal(legacy,0);
  }else{
   await page.waitForTimeout(700);assert(legacy>0);assert.equal(tokens,0);assert.equal(rpcCalls.length,0);assert.equal(await page.getByText('격리 업무 RPC 테스트',{exact:true}).count(),0);assert(await login.isVisible());
  }
  assert.deepEqual(errors,[]);
  console.log("PASS browser mode="+preview);
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
