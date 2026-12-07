import { test, expect, type Page } from "@playwright/test";
async function setup(page: Page, hierarchy=false, defaultsEnabled=false) {
  const state = { touchParameters:false, user: null as { id: number; username: string; displayName: string } | null, sessionId: null as string | null,
    failLogin: false, locks: 0, logins: 0, executes:0, mode:"PERSONAL_FIRST" as "PERSONAL_FIRST"|"DEVICE_FIRST"|"FIXED", deviceDefault:4 as number|null, personal:{} as Record<string,number|null>, personalExecution:{} as Record<string,string>,deviceExecution:"MANUAL",stationId:1,deviceFontSize:"medium",devicePagePolicy:{mode:"INHERIT",pageSize:null} as {mode:string;pageSize:number|null},resultCount:1,deviceRefresh:{mode:"PERSONAL_FIRST",seconds:null} as {mode:string;seconds:number|null},personalRefresh:{} as Record<string,number|null>,deviceFullscreen:{mode:"PERSONAL_FIRST",enabled:null} as {mode:string;enabled:boolean|null},personalFullscreen:{} as Record<string,boolean|null>,idleSeconds:180,required:false,expireHierarchy:false,pending: null as (() => void) | null, delay: false, hierarchyRequests:[] as {path:string;csrf:string|null;authorization:string|null}[] };
  const refresh=()=>{const personal=state.personalRefresh[state.user?.username??""]??null,device=state.deviceRefresh;return {personal,device,fixed:device.mode==="FIXED",seconds:device.mode==="FIXED"?device.seconds:device.mode==="DEVICE_FIRST"?device.seconds??personal??0:personal??device.seconds??0};};
  const fullscreen=()=>{const personal=state.personalFullscreen[state.user?.username??""]??null,device=state.deviceFullscreen;return {personal,device,fixed:device.mode==="FIXED",enabled:device.mode==="FIXED"?device.enabled:device.mode==="DEVICE_FIRST"?device.enabled??personal??false:personal??device.enabled??false};};
  await page.route("**/api/workstations/current/**", async route => {
    const path = new URL(route.request().url()).pathname.split("/current")[1]!;
    let body: unknown = {};
    if (path === "/session") body = { user: state.user, sessionId: state.sessionId, csrfToken: "synthetic-csrf", idleSeconds: state.idleSeconds };
    else if(path==="/roster")body={workstation:{code:"TEST01",name:"測試工作站"},pinLength:6,users:[{username:"A",displayName:"員工 A"},{username:"B",displayName:"員工 B"}],page:1,hasNext:false};
    else if (path === "/login") {
      state.logins++;
      if (state.failLogin) { await route.fulfill({ status: 401, json: { error: { code: "PIN_SIGN_IN_FAILED" } } }); return; }
      const input = route.request().postDataJSON();
      state.user = { id: state.logins, username: input.username, displayName: input.username === "A" ? "員工 A" : "員工 B" };
      state.sessionId = `session-${state.logins}`;
      body = { user: state.user, sessionId: state.sessionId, csrfToken: "synthetic-session-csrf", idleSeconds: state.idleSeconds };
    } else if (path === "/lock" || path === "/logout") { state.locks++; state.user = null; state.sessionId = null; body = { status: "OK" }; }
    else if (path === "/activity") body = { status: "OK", sessionId: state.sessionId };
    else if(path==="/queries"){
      const queries=[{id:4,code:"ROOMS",name:"非敏感房間查詢"},...(defaultsEnabled?[{id:5,code:"SECOND",name:"第二查詢"}]:[])];
      const personalQueryId=state.personal[state.user?.username??""]??null;
      const available=queries.filter(q=>state.mode!=="FIXED"||q.id===state.deviceDefault);
      const useDevice=state.mode==="FIXED"||(state.mode==="DEVICE_FIRST"?state.deviceDefault!==null:personalQueryId===null);
      body={queries:available,workstationId:state.stationId,...(defaultsEnabled?{defaults:{available:true,deviceFontSize:state.deviceFontSize,devicePagePolicy:state.devicePagePolicy,refresh:refresh(),fullscreen:fullscreen(),mode:state.mode,personalQueryId,personalExecutionMode:state.personalExecution[state.user?.username??""]??"MANUAL",defaultExecutionMode:useDevice?state.deviceExecution:state.personalExecution[state.user?.username??""]??"MANUAL",defaultQueryId:state.mode==="FIXED"?state.deviceDefault:state.mode==="DEVICE_FIRST"?state.deviceDefault??personalQueryId:personalQueryId??state.deviceDefault}}:{})};
    }
    else if(path==="/queries/fullscreen"){state.personalFullscreen[state.user!.username]=route.request().postDataJSON().enabled;body={fullscreen:fullscreen()};}
    else if(path==="/queries/refresh"){state.personalRefresh[state.user!.username]=route.request().postDataJSON().seconds;body={refresh:refresh()};}
    else if(path==="/queries/default"){
      const input=route.request().postDataJSON();state.personal[state.user!.username]=input.queryId;state.personalExecution[state.user!.username]=input.executionMode??"MANUAL";body={status:"OK",personalQueryId:input.queryId,personalExecutionMode:state.personalExecution[state.user!.username]};
    }
    else if (path === "/queries/4"||path==="/queries/5") body = { parameters: [{ name: "WARD", label: "病區", dataType: "STRING", isRequired: state.required, optionMode: "NONE" },...(state.touchParameters?[{name:"NUM",label:"筆數",dataType:"NUMBER",isRequired:false,optionMode:"NONE"},{name:"DAY",label:"查詢日期",dataType:"DATE",isRequired:false,optionMode:"NONE"},{name:"AT",label:"查詢時間",dataType:"DATETIME",isRequired:false,optionMode:"NONE"}]:[])] };
    else if (hierarchy && path.startsWith("/queries/4/hierarchy/")) {
      const actor=state.user?.username,child=path.endsWith("/navigate")||path.endsWith("/refresh")&&state.hierarchyRequests.some(r=>r.path.endsWith("/navigate"));
      state.hierarchyRequests.push({path,csrf:route.request().headers()["x-workstation-csrf"]??null,authorization:route.request().headers().authorization??null});
      if(path.endsWith("/capabilities"))body={available:true};
      else if(route.request().method()==="DELETE")body={status:"OK"};
      else{
        if(child&&state.delay)await new Promise<void>(resolve=>{state.pending=resolve;});
        if(state.expireHierarchy){await route.fulfill({status:410,json:{error:{code:"HIERARCHY_CONTEXT_EXPIRED"}}});return;}
        const requested=path.endsWith("/page")?route.request().postDataJSON():{};
        const size=state.devicePagePolicy.mode==="FIXED"?state.devicePagePolicy.pageSize:requested.pageSize??state.devicePagePolicy.pageSize??20;
        body={pageSizeFixed:state.devicePagePolicy.mode==="FIXED",contextId:"A".repeat(43),expiresAtUtc:new Date(Date.now()+state.idleSeconds*1000).toISOString(),depth:child?2:1,trail:child?["主層","明細"]:["主層"],query:{name:child?"明細":"主層"},layout:"TABLE",controls:{page:1,search:null,sort:null,...(requested.pageSize?{pageSize:size}:{})},result:{columns:[{name:"ROOM"}],rows:[{ROOM:child?`${actor}-DETAIL-ONLY`:`${actor}-ROOT-ONLY`}]},pagination:{page:1,pageSize:size,totalRows:1,totalPages:1,capped:false},columns:[{key:"c0",name:"ROOM",label:"房間",canFilter:true,alignment:"LEFT"}],rowRefs:["B".repeat(43)],actions:child?[]:[{id:"open",label:"明細",trigger:"COLUMN",display:"PAGE",columnKey:"c0"}]};
      }
    }
    else if (path === "/queries/4/execute") {
      state.executes++;const actor = state.user?.username;
      if (state.delay) await new Promise<void>(resolve => { state.pending = resolve; });
      body = { result: { columns: [{ name: "ROOM" }], rows: Array.from({length:state.resultCount},(_,i)=>({ROOM:i===0?`${actor}-ROOM-ONLY`:`${actor}-ROW-${i+1}`})), truncated: false } };
    } else { await route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } }); return; }
    await route.fulfill({ status: 200, json: body }).catch(() => {});
  });
  await page.goto("/workstation");
  await expect(page.getByRole("status",{name:"",exact:true})).toContainText("已鎖定");
  return state;
}
async function login(page: Page, username = "A") {
  await page.getByRole("button",{name:`員工 ${username}`,exact:true}).click();
  await page.getByLabel("PIN", { exact: true }).fill("837294");
  await page.getByRole("button", { name: "登入", exact: true }).click();
  await expect(page.getByText(`目前使用者：員工 ${username}`)).toBeVisible();
}
async function query(page: Page) {
  await page.getByLabel("查詢", { exact: true }).selectOption("4");
  await expect(page.getByRole("textbox",{name:"病區",exact:true})).toBeVisible();
  await page.getByRole("button", { name: "執行查詢", exact: true }).click();
}
test("PIN login, query and A→B clear all A values before showing B; no credential storage", async ({ page }) => {
  await setup(page); await login(page); await query(page); await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();
  await page.getByRole("button", { name: "鎖定／切換使用者" }).click();
  await expect(page.getByRole("button", { name: "登入", exact: true })).toBeVisible();
  await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0); await expect(page.getByLabel("PIN", { exact: true })).toHaveValue("");
  await login(page, "B"); await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await expect(page.getByRole("button", { name: /匯出/ })).toHaveCount(0);
});
test("B verification failure leaves A cleared; no automatic PIN retry", async ({ page }) => {
  const state = await setup(page); await login(page); await query(page); await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();
  await page.getByRole("button", { name: "鎖定／切換使用者" }).click();
  await expect(page.getByLabel("PIN", { exact: true })).toBeVisible(); state.failLogin = true;
  await page.getByRole("button",{name:"員工 B",exact:true}).click(); await page.getByLabel("PIN", { exact: true }).fill("837295");
  await page.getByRole("button", { name: "登入", exact: true }).click();
  await expect(page.getByRole("status",{name:"",exact:true})).toContainText("無法登入"); expect(state.logins).toBe(2);
  await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0); await expect(page.getByLabel("PIN", { exact: true })).toHaveValue("");
});
test("late A query after identity clear cannot repopulate results", async ({ page }) => {
  const state = await setup(page); await login(page); state.delay = true; await query(page);
  await expect.poll(() => state.pending !== null).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(page.getByLabel("PIN", { exact: true })).toBeVisible();
  state.pending?.(); await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);
  await expect.poll(() => state.locks).toBeGreaterThan(0);
});
test("idle lock clears current results and calls server revocation", async ({ page }) => {
  await page.clock.install(); const state = await setup(page); await login(page); await query(page);
  await expect(page.getByText("A-ROOM-ONLY")).toBeVisible(); await page.clock.fastForward(181000);
  await expect.poll(() => state.locks).toBeGreaterThan(0); await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);
});
for (const [platform, width, height, touch] of [["Windows", 1280, 800, false], ["Android", 393, 851, true], ["iOS", 390, 844, true]] as const) {
  test(`${platform} touch-size PIN entry and landscape layout`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch }); const page = await context.newPage();
    await setup(page); const input = page.getByLabel("PIN", { exact: true }); await expect(input).toHaveAttribute("inputmode", "numeric");
    const box = await input.boundingBox(); expect(box!.height).toBeGreaterThanOrEqual(44);
    await login(page); await page.setViewportSize({ width: height, height: width });
    const button = page.getByRole("button", { name: "鎖定／切換使用者" }); const size = await button.boundingBox(); expect(size!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await context.close();
  });
}

test("shared PIN station uses same hierarchy controls and cookie/CSRF, A to B removes all previous levels",async({page})=>{
 const state=await setup(page,true);await login(page);
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 expect(state.hierarchyRequests.every(r=>r.csrf==="synthetic-session-csrf"&&r.authorization===null)).toBe(true);
 await page.getByRole("button",{name:"鎖定工作站並切換人員",exact:true}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toHaveCount(0);
 await expect(page.getByText("A-ROOT-ONLY",{exact:true})).toHaveCount(0);
 await login(page,"B");
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 await expect(page.getByRole("button",{name:"B-ROOT-ONLY",exact:true})).toBeVisible();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toHaveCount(0);
});
test("late child response after a PIN lock cannot repopulate the new identity",async({page})=>{
 const state=await setup(page,true);await login(page);
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 state.delay=true;await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect.poll(()=>state.pending!==null).toBe(true);
 await page.getByRole("button",{name:"鎖定工作站並切換人員",exact:true}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();
 await login(page,"B");
 state.pending?.();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toHaveCount(0);
 await expect(page.getByText("A-ROOT-ONLY",{exact:true})).toHaveCount(0);
});

test("paired workstation hides pairing controls and touch keypad edits and clears PIN",async({page})=>{
 await setup(page);
 await expect(page.getByText(/裝置已配對/)).toBeVisible();
 await expect(page.getByText(/配對此瀏覽器/)).toHaveCount(0);
 await page.getByRole("button",{name:"員工 A",exact:true}).click();
 const pin=page.getByLabel("PIN",{exact:true});
 await page.getByRole("button",{name:"8",exact:true}).click();
 await page.getByRole("button",{name:"3",exact:true}).click();
 await expect(pin).toHaveValue("83");
 await page.getByRole("button",{name:"刪除一位",exact:true}).click();
 await expect(pin).toHaveValue("8");
 await page.getByRole("button",{name:"清除",exact:true}).click();
 await expect(pin).toHaveValue("");
});

test("roster selection clears previous digits and enforces live policy length",async({page})=>{
 await setup(page);
 await expect(page.getByLabel("帳號",{exact:true})).toHaveAttribute("readonly","");
 await page.getByRole("button",{name:"員工 A",exact:true}).click();
 const pin=page.getByLabel("PIN",{exact:true});await pin.fill("837294");
 await page.getByRole("button",{name:"員工 B",exact:true}).click();await expect(pin).toHaveValue("");
 await expect(page.getByRole("button",{name:"登入",exact:true})).toBeDisabled();
 await expect(pin).toHaveAttribute("maxlength","6");
});

test("visibility return after silent lock restores roster without restoring the old user or result",async({page})=>{
 const state=await setup(page);await login(page);await query(page);
 await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();
 await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});document.dispatchEvent(new Event("visibilitychange"));});
 await expect.poll(()=>state.locks).toBeGreaterThan(0);
 await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>false});document.dispatchEvent(new Event("visibilitychange"));});
 await expect(page.getByRole("button",{name:"員工 B",exact:true})).toBeVisible();
 await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);
 await expect(page.getByLabel("PIN",{exact:true})).toHaveValue("");
 await login(page,"B");
});
test("remote session expiry restores authorized roster without manual page refresh",async({page})=>{
 const state=await setup(page);await login(page);await query(page);
 await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();
 state.user=null;state.sessionId=null;
 await expect(page.getByRole("button",{name:"員工 B",exact:true})).toBeVisible({timeout:10000});
 await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);
 await login(page,"B");
});

test("personal defaults follow the current user, do not execute automatically, and may be cleared",async({page})=>{
 const state=await setup(page,false,true);
 await login(page);
 const querySelect=page.getByLabel("查詢",{exact:true});
 await expect(querySelect).toHaveValue("4");
 await expect(page.getByRole("textbox",{name:"病區",exact:true})).toBeVisible();
 expect(state.executes).toBe(0);
 await querySelect.selectOption("5");
 await page.getByRole("button",{name:"設為個人預設",exact:true}).click();
 await expect(page.getByRole("status",{name:"",exact:true})).toContainText("已儲存個人預設");
 expect(state.personal.A).toBe(5);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await login(page,"B");await expect(querySelect).toHaveValue("4");
 expect(state.personal.B).toBeUndefined();expect(state.executes).toBe(0);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await login(page,"A");await expect(querySelect).toHaveValue("5");
 await page.getByRole("button",{name:"取消個人預設",exact:true}).click();
 await expect(page.getByRole("status",{name:"",exact:true})).toContainText("已取消個人預設");
 expect(state.personal.A).toBeNull();
});
test("device priority and fixed mode apply on next login, without automatic execution",async({page})=>{
 const state=await setup(page,false,true);state.personal.A=5;state.mode="DEVICE_FIRST";
 await login(page);const select=page.getByLabel("查詢",{exact:true});await expect(select).toHaveValue("4");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 state.mode="FIXED";await login(page);
 await expect(select).toHaveValue("4");await expect(select).toBeDisabled();
 await expect(page.getByRole("button",{name:"設為個人預設",exact:true})).toHaveCount(0);
 expect(state.executes).toBe(0);
});

test("personal auto execute runs once after login and does not carry to the next account",async({page})=>{
 const state=await setup(page,false,true);
 await login(page);
 await page.getByLabel("個人預設執行方式").selectOption("EXECUTE");
 await page.getByRole("button",{name:"設為個人預設",exact:true}).click();
 await expect(page.getByRole("status",{name:"",exact:true})).toContainText("已儲存個人預設");
 expect(state.executes).toBe(0);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await login(page,"A");await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();
 expect(state.executes).toBe(1);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await login(page,"B");await expect(page.getByRole("textbox",{name:"病區",exact:true})).toBeVisible();
 await expect(page.getByText("A-ROOM-ONLY")).toHaveCount(0);expect(state.executes).toBe(1);
});
test("device auto execute with missing required parameter waits for explicit submit",async({page})=>{
 const state=await setup(page,false,true);state.deviceExecution="EXECUTE";state.required=true;
 await login(page);await expect(page.getByRole("status",{name:"",exact:true})).toContainText("請先輸入");
 await page.getByRole("textbox",{name:"病區",exact:true}).fill("WARD");
 expect(state.executes).toBe(0);
 await page.getByRole("button",{name:"執行查詢",exact:true}).click();
 await expect(page.getByText("A-ROOM-ONLY")).toBeVisible();expect(state.executes).toBe(1);
});
test("device auto hierarchy starts one authorized context and does not reopen after close",async({page})=>{
 const state=await setup(page,true,true);state.deviceExecution="HIERARCHY";
 await login(page);await expect(page.getByText("A-ROOT-ONLY")).toBeVisible();
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/contexts")).length).toBe(1);
 expect(state.executes).toBe(0);
 await page.getByRole("button",{name:"關閉並清除查詢"}).click();
 await expect(page.getByRole("button",{name:"開啟多層分頁查詢"})).toBeVisible();
 await expect(page.getByText("A-ROOT-ONLY")).toHaveCount(0);
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/contexts")).length).toBe(1);
});

test("unavailable automatic hierarchy does not fall back to unrequested execution",async({page})=>{
 const state=await setup(page,false,true);state.deviceExecution="HIERARCHY";
 await login(page);await expect(page.getByRole("status",{name:"",exact:true})).toContainText("預設多層分頁查詢目前不可使用");
 expect(state.executes).toBe(0);expect(state.hierarchyRequests).toHaveLength(0);
 await expect(page.getByRole("button",{name:"執行查詢",exact:true})).toBeEnabled();
});

test("PIN hierarchy uses workstation idle duration at second layer and restores roster",async({page})=>{
 await page.clock.install();const state=await setup(page,true);state.idleSeconds=300;await login(page);
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 await page.clock.fastForward(121000);
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 await page.clock.fastForward(184000);
 await expect(page.getByRole("button",{name:"員工 B",exact:true})).toBeVisible();
 await expect(page.getByLabel("PIN",{exact:true})).toHaveValue("");
 await expect(page.getByRole("region",{name:"多層資料查詢"})).toHaveCount(0);
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toHaveCount(0);
 await expect(page.getByText(/查詢階層已到期/)).toHaveCount(0);
 expect(state.locks).toBe(1);
 await login(page,"B");
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toHaveCount(0);
});
test("PIN server context expiry clears rows without locking a still-valid session or reissuing the root query",async({page})=>{
 const state=await setup(page,true);await login(page);
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 await expect(page.getByRole("button",{name:"A-ROOT-ONLY",exact:true})).toBeVisible();
 state.expireHierarchy=true;
 await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(page.getByText("目前使用者：員工 A")).toBeVisible();
 await expect(page.getByRole("region",{name:"多層資料查詢"})).toHaveCount(0);
 await expect(page.getByText("A-ROOT-ONLY",{exact:true})).toHaveCount(0);
 await expect(page.getByRole("status",{name:"",exact:true})).toContainText("多層查詢已到期");
 expect(state.locks).toBe(0);
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/contexts")).length).toBe(1);
});
test("PIN root and PAGE details share fullscreen layout and four font sizes",async({page})=>{
 const state=await setup(page,true);await login(page);
 await page.getByLabel("查詢",{exact:true}).selectOption("4");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const workspace=page.getByRole("region",{name:"多層資料查詢"});
 const font=workspace.getByLabel("字體大小");
 await expect(workspace).toHaveCSS("position","fixed");
 await expect(font).toHaveValue("medium");
 await expect(workspace.locator("table")).toHaveCSS("font-size","16px");
 const queries=state.hierarchyRequests.length;
 await font.selectOption("large");await expect(workspace.locator("table")).toHaveCSS("font-size","20px");
 await font.selectOption("small");await expect(workspace.locator("table")).toHaveCSS("font-size","13px");
 await font.selectOption("extra-large");await expect(workspace.locator("table")).toHaveCSS("font-size","26px");
 expect(state.hierarchyRequests.length).toBe(queries);
 await font.selectOption("large");
 await workspace.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(workspace.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 await expect(workspace).toHaveCSS("position","fixed");
 await expect(font).toHaveValue("large");
 await expect(workspace.locator("table")).toHaveCSS("font-size","20px");
 await workspace.getByRole("button",{name:"返回上一層"}).click();
 await expect(workspace.getByRole("button",{name:"A-ROOT-ONLY",exact:true})).toBeVisible();
 await expect(font).toHaveValue("large");
 await page.setViewportSize({width:390,height:844});
 await expect(workspace.getByRole("button",{name:"鎖定工作站並切換人員"})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("PIN normal query and hierarchy share four font sizes without requery and retain on lock",async({page})=>{
 const state=await setup(page,true);await login(page);await query(page);
 const normal=page.getByLabel("一般查詢字體大小",{exact:true});
 const result=page.locator(".workstation-results table");
 await expect(result.getByText("A-ROOM-ONLY")).toBeVisible();
 await expect(normal).toHaveValue("medium");
 for(const [size,pixels] of [["small","13px"],["medium","16px"],["large","20px"],["extra-large","26px"]] as const){
  await normal.selectOption(size);
  await expect(result.locator("td").first()).toHaveCSS("font-size",pixels);
 }
 expect(state.executes).toBe(1);
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const workspace=page.getByRole("region",{name:"多層資料查詢"});
 const font=workspace.getByLabel("字體大小",{exact:true});
 await expect(font).toHaveValue("extra-large");
 await expect(workspace.locator("table")).toHaveCSS("font-size","26px");
 await workspace.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(workspace.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 await expect(font).toHaveValue("extra-large");
 const requestCount=state.hierarchyRequests.length;
 await font.selectOption("large");
 await expect(workspace.locator("table")).toHaveCSS("font-size","20px");
 expect(state.hierarchyRequests.length).toBe(requestCount);
 await workspace.getByRole("button",{name:"關閉並清除查詢"}).click();
 await expect(normal).toHaveValue("large");
 await page.getByRole("button",{name:"執行查詢",exact:true}).click();
 await expect(result.locator("td").first()).toHaveCSS("font-size","20px");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();
 await expect(result).toHaveCount(0);
 await login(page,"B");await query(page);
 await expect(normal).toHaveValue("large");
 await expect(result.locator("td").first()).toHaveCSS("font-size","20px");
});

test("device font default, browser persistence, admin change and station separation",async({page})=>{
 const state=await setup(page,false,true);state.deviceFontSize="extra-large";
 await login(page);
 const font=page.getByLabel("一般查詢字體大小",{exact:true});
 await expect(font).toHaveValue("extra-large");
 await font.selectOption("small");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();
 await page.reload();await login(page,"B");await expect(font).toHaveValue("small");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 state.stationId=2;state.deviceFontSize="large";await login(page);
 await expect(font).toHaveValue("large");await font.selectOption("medium");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 state.stationId=1;state.deviceFontSize="extra-large";await login(page);
 await expect(font).toHaveValue("small");
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 state.deviceFontSize="large";await login(page);
 await expect(font).toHaveValue("large");
 const stored=await page.evaluate(()=>Object.entries(localStorage));
 expect(stored.every(([key,value])=>/^uqp\.workstation\.font\.\d+$/.test(key)&&Object.keys(JSON.parse(value)).sort().join(",")==="baseline,value")).toBe(true);
});

test("PIN ordinary query pages the delivered bounded result without another execution",async({page})=>{
 const state=await setup(page);state.resultCount=43;await login(page);await query(page);
 const table=page.locator(".workstation-results tbody"),nav=page.getByRole("navigation",{name:"一般查詢分頁"});
 await expect(table.locator("tr")).toHaveCount(20);
 await expect(nav.getByText("共 43 筆")).toBeVisible();
 await nav.getByRole("button",{name:"下一頁"}).click();
 await expect(table.getByText("A-ROW-21",{exact:true})).toBeVisible();
 await nav.getByRole("button",{name:"下一頁"}).click();
 await expect(table.locator("tr")).toHaveCount(3);
 await expect(nav.getByRole("button",{name:"下一頁"})).toBeDisabled();
 await nav.getByLabel("一般查詢每頁筆數").selectOption("10");
 await expect(table.locator("tr")).toHaveCount(10);
 await expect(table.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 expect(state.executes).toBe(1);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await expect(table).toHaveCount(0);
});

test("PIN fixed device page size applies to ordinary and each hierarchy layer after user switch",async({page})=>{
 const state=await setup(page,true,true);state.resultCount=43;state.devicePagePolicy={mode:"FIXED",pageSize:15};
 await login(page);await query(page);
 const ordinary=page.getByLabel("一般查詢每頁筆數");await expect(ordinary).toHaveValue("15");await expect(ordinary).toBeDisabled();
 await expect(page.locator(".workstation-results tbody tr")).toHaveCount(15);
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const layered=page.getByLabel("本層每頁筆數");await expect(layered).toHaveValue("15");await expect(layered).toBeDisabled();
 await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();await expect(layered).toHaveValue("15");await expect(layered).toBeDisabled();
 await page.getByRole("button",{name:"鎖定工作站並切換人員"}).click();await login(page,"B");await query(page);
 await expect(ordinary).toHaveValue("15");await expect(ordinary).toBeDisabled();
});
test("PIN adjustable device page default permits ordinary and hierarchy changes",async({page})=>{
 const state=await setup(page,true,true);state.resultCount=43;state.devicePagePolicy={mode:"DEFAULT",pageSize:15};
 await login(page);await query(page);
 const ordinary=page.getByLabel("一般查詢每頁筆數");await expect(ordinary).toHaveValue("15");await ordinary.selectOption("10");
 await expect(page.locator(".workstation-results tbody tr")).toHaveCount(10);expect(state.executes).toBe(1);
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const layered=page.getByLabel("本層每頁筆數");await expect(layered).toHaveValue("15");await layered.selectOption("5");await expect(layered).toHaveValue("5");
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/page"))).toHaveLength(1);
 await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();await expect(layered).toHaveValue("15");
});

test("PIN automatic ordinary refresh uses configured interval without extending idle lock",async({page})=>{
 await page.clock.install();const state=await setup(page,false,true);state.deviceRefresh={mode:"FIXED",seconds:60};
 await login(page);await query(page);await expect(page.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 await expect(page.getByLabel("個人刷新頻率")).toBeDisabled();
 await page.clock.runFor(61000);await expect.poll(()=>state.executes).toBe(2);
 await expect(page.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 await page.clock.runFor(125000);await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();
 const count=state.executes;await page.clock.runFor(120000);expect(state.executes).toBe(count);
});
test("PIN user refresh preference persists independently of query and manual refresh reruns result",async({page})=>{
 const state=await setup(page,false,true);await login(page);await query(page);
 await expect(page.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 await page.getByLabel("個人刷新頻率").selectOption("60");await expect.poll(()=>state.personalRefresh.A).toBe(60);
 await page.getByRole("button",{name:"重新整理",exact:true}).click();await expect.poll(()=>state.executes).toBe(2);
 await expect(page.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();await login(page,"B");
 await expect(page.getByLabel("個人刷新頻率")).toHaveValue("inherit");
});
test("PIN manual refresh of current hierarchy does not recreate root context",async({page})=>{
 const state=await setup(page,true,true);await login(page);await query(page);
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();await page.getByRole("button",{name:"A-ROOT-ONLY",exact:true}).click();
 await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 await page.getByRole("button",{name:"重新整理本層",exact:true}).click();await expect(page.getByText("A-DETAIL-ONLY",{exact:true})).toBeVisible();
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/refresh"))).toHaveLength(1);
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/contexts"))).toHaveLength(1);
});

test("device fullscreen expands ordinary and hierarchy view, lock clears expanded layout",async({page})=>{
 const state=await setup(page,true,true);state.deviceFullscreen={mode:"FIXED",enabled:true};await login(page);await query(page);
 await expect(page.locator(".workstation-pin-expanded")).toHaveCount(1);
 await expect(page.getByLabel("個人預設顯示模式")).toBeDisabled();
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const layer=page.getByRole("region",{name:"多層資料查詢"});
 await expect(layer.getByRole("button",{name:/^(瀏覽器全螢幕|退出全螢幕)$/})).toBeVisible();
 await layer.getByRole("button",{name:"鎖定工作站並切換人員"}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();await expect(page.locator(".workstation-pin-expanded")).toHaveCount(0);
 await login(page,"B");await expect(page.locator(".workstation-pin-expanded")).toHaveCount(1);
});
test("personal fullscreen is saved for the current user only",async({page})=>{
 const state=await setup(page,false,true);await login(page);
 await page.getByLabel("個人預設顯示模式").selectOption("true");
 await expect(page.locator(".workstation-pin-expanded")).toHaveCount(1);expect(state.personalFullscreen.A).toBe(true);
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();await login(page,"B");
 await expect(page.locator(".workstation-pin-expanded")).toHaveCount(0);
 await expect(page.getByLabel("個人預設顯示模式")).toHaveValue("inherit");
});

test("shared styles preserve PIN touch targets and selected query font",async({page})=>{
 const state=await setup(page,false,true);state.deviceFontSize="extra-large";
 await page.getByRole("button",{name:"員工 A",exact:true}).click();
 const pin=page.getByLabel("PIN",{exact:true});
 await expect(pin).toHaveCSS("border-radius","9px");
 await expect(pin).toHaveCSS("min-height","48px");
 await pin.fill("837294");await page.getByRole("button",{name:"登入",exact:true}).click();
 await expect(page.getByText("目前使用者：員工 A")).toBeVisible();
 await query(page);
 await expect(page.getByText("A-ROOM-ONLY",{exact:true})).toBeVisible();
 const control=page.getByLabel("一般查詢每頁筆數");
 await expect(control).toHaveCSS("min-height","48px");
 await expect(control).toHaveCSS("border-radius","9px");
 await expect(control).toHaveCSS("font-size","26px");
});


test("PIN font and refresh preferences align horizontally and wrap without overflow",async({page})=>{
 await page.setViewportSize({width:1200,height:1000});
 const state=await setup(page,true,true);state.deviceFontSize="large";state.deviceRefresh={mode:"PERSONAL_FIRST",seconds:60};
 await login(page);await query(page);
 const toolbar=page.locator(".workstation-query-toolbar");
 const font=toolbar.getByLabel("一般查詢字體大小");
 const refresh=toolbar.getByLabel("個人刷新頻率");
 const field=toolbar.locator(".query-refresh-field");
 await expect(field).toHaveCSS("flex-direction","row");
 await expect(field).toHaveCSS("align-items","center");
 await expect(toolbar.locator(".query-refresh-status")).toContainText("每1分鐘");
 for(const size of ["large","extra-large"]){
  await font.selectOption(size);
  await expect(font).toHaveCSS("font-size",size==="large"?"20px":"26px");
  const a=await font.boundingBox(),b=await refresh.boundingBox(),label=await field.locator("span").boundingBox();
  expect(a&&b&&label).toBeTruthy();
  expect(Math.abs(a!.y+a!.height/2-b!.y-b!.height/2)).toBeLessThanOrEqual(2);
  expect(Math.abs(label!.y+label!.height/2-b!.y-b!.height/2)).toBeLessThanOrEqual(2);
 }
 await page.setViewportSize({width:360,height:900});
 await expect.poll(()=>toolbar.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await expect(refresh).toBeVisible();
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const hierarchy=page.getByRole("navigation",{name:"查詢層級操作"});
 await expect(hierarchy.locator(".query-refresh-field")).toHaveCSS("flex-direction","row");
 await expect(hierarchy.getByLabel("多層查詢刷新頻率")).toBeVisible();
});


test("PIN touch inputs provide appropriate keyboards and calendar without persisting values",async({page})=>{
 await page.setViewportSize({width:780,height:1000});
 const state=await setup(page,true,true);state.touchParameters=true;
 await login(page);await page.getByLabel("查詢",{exact:true}).selectOption("4");
 const text=page.getByLabel("病區",{exact:true});await text.click();
 const keyboard=page.getByRole("group",{name:"觸控鍵盤：病區"});
 await keyboard.getByRole("button",{name:"A",exact:true}).click();
 await keyboard.getByRole("button",{name:"數字／符號",exact:true}).click();
 await keyboard.getByRole("button",{name:"1",exact:true}).click();
 await expect(text).toHaveValue("A1");
 await keyboard.getByRole("button",{name:"退格",exact:true}).click();await expect(text).toHaveValue("A");
 await keyboard.getByRole("button",{name:"完成",exact:true}).click();await expect(keyboard).toHaveCount(0);
 await page.getByLabel("筆數",{exact:true}).click();
 const number=page.getByRole("group",{name:"觸控鍵盤：筆數"});
 await expect(number.getByRole("button",{name:"英文字母"})).toHaveCount(0);
 await number.getByRole("button",{name:"1",exact:true}).click();await number.getByRole("button",{name:"2",exact:true}).click();
 await expect(page.getByLabel("筆數",{exact:true})).toHaveValue("12");
 await page.getByRole("button",{name:"日期選擇：查詢日期",exact:true}).click();
 await expect(number).toHaveCount(0);
 const calendar=page.getByRole("group",{name:"觸控日曆：查詢日期"});
 await calendar.getByLabel("選擇年份").selectOption("2026");await calendar.getByLabel("選擇月份").selectOption("12");
 await calendar.getByRole("button",{name:"2026-12-04",exact:true}).click();
 await expect(page.getByLabel("查詢日期",{exact:true})).toHaveValue("2026-12-04");
 await page.getByRole("button",{name:"日期選擇：查詢時間",exact:true}).click();
 const dt=page.getByRole("group",{name:"觸控日曆：查詢時間"});
 await dt.getByLabel("選擇年份").selectOption("2026");await dt.getByLabel("選擇月份").selectOption("12");
 await dt.getByRole("button",{name:"2026-12-04",exact:true}).click();await dt.getByLabel("選擇時間").fill("09:30");
 await dt.getByRole("button",{name:"完成",exact:true}).click();await expect(page.getByLabel("查詢時間",{exact:true})).toHaveValue("2026-12-04T09:30");
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 await page.getByLabel("本層搜尋",{exact:true}).click();
 const search=page.getByRole("group",{name:"觸控鍵盤：本層搜尋"});
 await search.getByRole("button",{name:"B",exact:true}).click();await expect(page.getByLabel("本層搜尋",{exact:true})).toHaveValue("B");
 await page.getByRole("button",{name:"鎖定工作站並切換人員"}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();await expect(search).toHaveCount(0);
 await login(page,"B");await page.getByLabel("查詢",{exact:true}).selectOption("4");await expect(page.getByLabel("病區",{exact:true})).toHaveValue("");
 await expect(page.getByLabel("查詢日期",{exact:true})).toHaveValue("");
});


test("fixed device fullscreen fills the actual viewport even if native fullscreen is denied",async({page})=>{
 await page.addInitScript(()=>{Object.defineProperty(Element.prototype,"requestFullscreen",{configurable:true,value:()=>Promise.reject(new DOMException("Synthetic denial","NotAllowedError"))});});
 await page.setViewportSize({width:1440,height:900});
 const state=await setup(page,false,true);state.deviceFullscreen={mode:"FIXED",enabled:true};
 await login(page);
 const root=page.locator("main.workstation-pin-expanded");
 await expect(root).toBeVisible();
 await expect(page.getByLabel("個人預設顯示模式")).toBeDisabled();
 await expect(page.getByRole("status",{name:"目前顯示模式"})).toContainText("全螢幕滿版");
 for(const [width,height] of [[1440,900],[360,800]]){
  await page.setViewportSize({width,height});
  await expect.poll(()=>root.evaluate(el=>{const r=el.getBoundingClientRect();return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)];})).toEqual([0,0,width,height]);
 }
 await page.getByRole("button",{name:"鎖定／切換使用者"}).click();
 await expect(page.getByLabel("PIN",{exact:true})).toBeVisible();await expect(root).toHaveCount(0);
 await login(page,"B");await expect(root).toBeVisible();
});


test("PIN numeric touch keypad preserves nine-grid geometry and separate edit keys on desktop and phone",async({page})=>{
 await page.setViewportSize({width:1000,height:1000});
 const state=await setup(page,false,true);state.touchParameters=true;
 await login(page);await page.getByLabel("查詢",{exact:true}).selectOption("4");
 const field=page.getByLabel("筆數",{exact:true});await field.click();
 const panel=page.getByRole("group",{name:"觸控鍵盤：筆數"});
 const pad=panel.locator(".touch-query-keys.numeric"),keys=pad.getByRole("button");
 await expect(keys).toHaveText(["1","2","3","4","5","6","7","8","9","清除","0","⌫"]);
 for(const width of [1000,360]){
  await page.setViewportSize({width,height:1000});
  await expect.poll(()=>keys.evaluateAll(elements=>{
   const boxes=elements.map(el=>el.getBoundingClientRect());
   return boxes.length===12&&boxes.every((b,i)=>b.height>=64&&Math.abs(b.x-boxes[i%3]!.x)<=2&&Math.abs(b.y-boxes[Math.floor(i/3)*3]!.y)<=2)&&boxes[0]!.x<boxes[1]!.x&&boxes[1]!.x<boxes[2]!.x&&boxes[0]!.y<boxes[3]!.y&&boxes[3]!.y<boxes[6]!.y&&boxes[6]!.y<boxes[9]!.y;
  })).toBe(true);
  await expect.poll(()=>panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
 }
 const press=(name:string)=>panel.getByRole("button",{name,exact:true}).click();
 await press("1");await press("2");await press("0");await expect(field).toHaveValue("120");
 await press("退格");await expect(field).toHaveValue("12");
 await press("切換正負號");await expect(field).toHaveValue("-12");
 await press("小數點");await press("5");await expect(field).toHaveValue("-12.5");
 await press("切換正負號");await expect(field).toHaveValue("12.5");
 await press("清除");await expect(field).toHaveValue("");
 await press("9");await press("完成");await expect(panel).toHaveCount(0);await expect(field).toHaveValue("9");
 expect(state.executes).toBe(0);
 await field.click();await press("關閉數字鍵盤");await expect(panel).toHaveCount(0);
 await field.fill("42");await expect(field).toHaveValue("42");
});


test("PIN hierarchy text search uses the same nine-grid numeric mode with separate literal symbols",async({page})=>{
 await page.setViewportSize({width:1000,height:1000});
 const state=await setup(page,true,true);await login(page);await query(page);
 await page.getByRole("button",{name:"開啟多層分頁查詢",exact:true}).click();
 const field=page.getByLabel("本層搜尋",{exact:true});await field.click();
 const panel=page.getByRole("group",{name:"觸控鍵盤：本層搜尋",exact:true});
 const press=(name:string)=>panel.getByRole("button",{name,exact:true}).click();
 await press("數字／符號");
 const keys=panel.locator(".touch-query-keys.numeric").getByRole("button");
 await expect(keys).toHaveText(["1","2","3","4","5","6","7","8","9","清除","0","⌫"]);
 for(const width of [1000,360]){
  await page.setViewportSize({width,height:1000});
  await expect.poll(()=>keys.evaluateAll(elements=>{const b=elements.map(el=>el.getBoundingClientRect());return b.length===12&&b.every((r,i)=>r.height>=64&&Math.abs(r.x-b[i%3]!.x)<=2&&Math.abs(r.y-b[Math.floor(i/3)*3]!.y)<=2)&&b[0]!.x<b[1]!.x&&b[1]!.x<b[2]!.x&&b[0]!.y<b[3]!.y&&b[3]!.y<b[6]!.y&&b[6]!.y<b[9]!.y;})).toBe(true);
  await expect.poll(()=>panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
 }
 await press("0");await press("0");await press("1");await expect(field).toHaveValue("001");
 await press("-");await press("2");await press(".");await press("3");await expect(field).toHaveValue("001-2.3");
 await press("退格");await expect(field).toHaveValue("001-2.");
 await press("空白");await press("英文字母");await press("A");await expect(field).toHaveValue("001-2. A");
 await press("數字／符號");await press("清除");await expect(field).toHaveValue("");
 await press("9");await press("完成");await expect(panel).toHaveCount(0);await expect(field).toHaveValue("9");
 expect(state.hierarchyRequests.filter(r=>r.path.endsWith("/page"))).toHaveLength(0);
});
