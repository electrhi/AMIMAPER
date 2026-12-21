const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
 const preview = process.env.VITE_AMIMAPER_AUTH_PREVIEW === "true";
 const browser = await chromium.launch({headless:true});
 try {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  let tokens=0, legacy=0, logout=0, reject=true;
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
   await page.reload();
   await page.getByText("인증 확인 완료. 업무 데이터 접근은 차단되어 있습니다.").waitFor();
   await page.getByRole("button",{name:"로그아웃",exact:true}).click();
   await login.waitFor();assert.equal(logout,1);
   await page.reload();await login.waitFor();assert.equal(legacy,0);
  }else{
   await page.waitForTimeout(700);assert(legacy>0);assert.equal(tokens,0);assert(await login.isVisible());
  }
  assert.deepEqual(errors,[]);
  console.log("PASS browser mode="+preview);
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
