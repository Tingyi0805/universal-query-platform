import { test, expect, type Page } from "@playwright/test";
async function setup(page: Page,manage=false) {
  const widget = { id: 1, widgetType: "TEXT", title: "合成標題", sourceKey: null, staticText: "固定合成文字", x: 10, y: 20, width: 300, height: 60, fontSize: 24, alignment: "LEFT", config: { color: "#112233", preservedStyle: { marker: "synthetic" } }, sortOrder: 0 };
  const state = { revision: 1, conflict: false, disabled: false, race: false, pending: false, sourceEnabled: true, missingVersion: false, writes: [] as any[], legacy: [] as string[],
    chartProjectionCalls: [] as {method:string;body:string|null;authorization:string|null}[],
    chartProjectionRevoked: false,
    chartCreateAllowed:false,chartLayoutAllowed:false,chartActivated:false,chartCreateCalls:[] as unknown[],
    chartCreateReject:false,
    chartSavedConfig:null as Record<string,unknown>|null,
    chartReadbackCalls:[] as {method:string;authorization:string|null}[],
    profiles: [
      { id: 1, name: "橫向合成版型", isDefault: true, sortOrder: 0, canvasWidth: 1920, canvasHeight: 1080, config: { backgroundColor: "#abcdef", retained: true }, widgets: [widget,
        { ...widget, id: 2, widgetType: "FIELD", staticText: null, sourceKey: "NAME", y: 100, config: { dataSourceKey: "WARD", color: "#223344" } },
        { ...widget, id: 3, widgetType: "TABLE", staticText: null, sourceKey: null, y: 200, width: 900, height: 300, config: { dataSourceKey: "PRIMARY", columns: ["NAME"], retainedTable: true } }] },
      { id: 2, name: "直向合成版型", isDefault: false, sortOrder: 1, canvasWidth: 1080, canvasHeight: 1920, config: { retainedPortrait: true }, widgets: [{ ...widget, id: 4, staticText: "直向固定合成文字" }] },
    ] };
  const version = () => state.revision.toString(16).padStart(64, "0");
  const primary = { sourceKey: "PRIMARY", queryDefinitionId: 20, parameters: {}, refreshSeconds: 30, pageSize: 5, pageSeconds: 10, maxRows: 100, requiresConversion: false };
  const config = () => ({ version: state.missingVersion ? undefined : version(), editable: !state.chartActivated, isActive: state.chartActivated, dashboardMode: state.chartActivated ? "QUERY_ONLY" : "QUERY_ONLY_DISABLED", overCapacity: false, primary, sources: [{ ...primary, id: 10, sourceKey: "WARD", queryDefinitionId: state.pending ? null : 21, isEnabled: state.sourceEnabled }] });
  await page.addInitScript((canManage:boolean) => sessionStorage.setItem("uqp.auth", JSON.stringify({ accessToken: "synthetic", user: { id: 1, username: "synthetic", displayName: "合成", permissions: ["DESIGN_QUERY", "VIEW_QUERY", "EXECUTE_QUERY",...(canManage?["MANAGE_USERS"]:[])] } })),manage);
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/configuration")) { await route.fulfill(state.disabled ? { status: 404, json: { error: { code: "QUERY_SOURCE_MANAGEMENT_DISABLED", message: "SQL private synthetic" } } } : { json: config() }); return; }
    if (path === "/api/dashboards/1/charts/v1/layout-capabilities") {
      await route.fulfill({json:{
        canManage:state.chartLayoutAllowed,
        reason:state.chartLayoutAllowed?"READY":"TEST_AUTHORIZATION_INACTIVE"
      }});return;
    }
    if (path === "/api/dashboards/1/charts/v1/capabilities") {
      await route.fulfill({json:{canCreate:state.chartCreateAllowed}});return;
    }
    if (path === "/api/dashboards/1/charts/v1" && request.method() === "POST") {
      const posted=request.postDataJSON() as Record<string,unknown>;
      state.chartCreateCalls.push(posted);
      if(state.chartCreateReject){
        await route.fulfill({status:503,json:{
          error:{code:"CHART_TRUSTED_CREATE_REQUIRED"}
        }});
        return;
      }
      if(!state.chartCreateAllowed){
        await route.fulfill({status:404,json:{error:{code:"CHART_NOT_AVAILABLE"}}});
        return;
      }
      // Emulate SQL-owned persistence, not a claim in the 201 response.
      state.chartSavedConfig=structuredClone(posted.config as Record<string,unknown>);
      const place=posted.placement as {x:number;y:number;width:number;height:number};
      // Test-only JSON fixture permits the extra persisted Widget fields;
      // the production UI never trusts this object as a create receipt.
      (state.profiles[0]!.widgets as unknown as Array<Record<string,unknown>>).push({
        ...widget,id:88,profileId:1,widgetType:"CHART",title:"受控圖表",
        sourceKey:"PRIMARY",staticText:null,
        ...place,config:{},sortOrder:40,
      });
      await route.fulfill({status:201,json:{
        widgetId:88,sealRevision:"0011223344556677",
        auditLogId:"9007199254740993",
      }});
      return;
    }
    if (path === "/api/dashboards/1/charts/v1/88/readback") {
      state.chartReadbackCalls.push({method:request.method(),authorization:request.headers()["authorization"]??null});
      if(request.method()!=="GET"||!state.chartSavedConfig){
        await route.fulfill({status:404,json:{error:{code:"CHART_NOT_AVAILABLE"}}});return;
      }
      await route.fulfill({json:{widgetId:88,sealRevision:"0011223344556677",
        config:structuredClone(state.chartSavedConfig)}});
      return;
    }
    if (path === "/api/dashboards/1/charts/v1/88/projection") {
      state.chartProjectionCalls.push({method:request.method(),body:request.postData(),authorization:request.headers()["authorization"]??null});
      if(state.chartProjectionRevoked){
        await route.fulfill({status:503,json:{error:{code:"CHART_TRUSTED_DELIVERY_REQUIRED"}}});
        return;
      }
      await route.fulfill({json:{chartType:"BAR",showLegend:true,points:[{label:"診間 A",value:9}]}});
      return;
    }
    if (path === "/api/dashboards/1/layout" && request.method() === "GET") {
      const profiles = structuredClone(state.profiles);
      if (state.race) { state.revision++; state.race = false; }
      await route.fulfill({ json: { profiles } }); return;
    }
    if (path.endsWith("/query-sources/v1/layout") && request.method() === "PUT") {
      const body = request.postDataJSON(); state.writes.push(body);
      if (state.conflict || body.expectedVersion !== version()) { await route.fulfill({ status: 409, json: { error: { code: "QUERY_SOURCE_VERSION_CONFLICT", message: "private SQL" } } }); return; }
      state.profiles = body.profiles; state.revision++; await route.fulfill({ json: { version: version() } }); return;
    }
    if (/query-sources\/v1\/[^/]+\/(?:page|preview)$/.test(path)) {
      await route.fulfill({ json: { page: 1, totalPages: 1, snapshotId: "11111111-1111-4111-8111-111111111111", result: { columns: [{ name: "NAME" }], rows: [{ NAME: "合○測試" }] } } }); return;
    }
    if (/\/preview$|\/data-sources/.test(path) || (path.endsWith("/layout") && request.method() === "PUT")) { state.legacy.push(path); await route.fulfill({ status: 500, json: { error: { code: "LEGACY_FORBIDDEN" } } }); return; }
    await route.fulfill({ json: { organizationName: "Synthetic", platformName: "UQP", columns: [], profiles: [] } });
  });
  return state;
}
const save = (page: Page) => page.getByRole("button", { name: "儲存版面", exact: true });

test("existing multi-screen layouts round-trip fixed text fields tables geometry styles and SourceKeys without initialization writes", async ({ page }) => {
  const state = await setup(page), original = structuredClone(state.profiles);
  await page.goto("/designer/dashboards/1/layout"); await expect(page.getByText("固定合成文字", { exact: true })).toBeVisible(); expect(state.writes).toHaveLength(0);
  await save(page).click(); await expect(page.getByText("Dashboard 版面已儲存。", { exact: true })).toBeVisible();
  expect(state.writes[0].profiles).toEqual(original); expect(state.legacy).toEqual([]);
  page.once("dialog", d => void d.accept()); await page.getByRole("button", { name: "重新載入版型與版本", exact: true }).click();
  await expect(page.getByText("固定合成文字", { exact: true })).toBeVisible(); await expect(page.getByLabel("畫布寬度", { exact: true })).toHaveValue("1920"); expect(state.profiles).toEqual(original);
  await page.locator(".layout-sidebar > select").selectOption({ label: "直向合成版型 (1080×1920)" });
  await expect(page.getByText("直向固定合成文字", { exact: true })).toBeVisible(); await expect(page.getByLabel("畫布高度", { exact: true })).toHaveValue("1920");
});

test("saved Dashboard widgets accept complete X/Y/width/height edits and Escape without intermediate clamping", async ({ page }) => {
  // This covers multiple complete UI edit gestures + save + reload. Keep the
  // per-test timeout independent of the 350-case single-worker browser suite.
  test.setTimeout(60_000);
  const state = await setup(page);
  await page.goto("/designer/dashboards/1/layout");
  await expect(page.getByText("固定合成文字", {exact:true})).toBeVisible();
  // Click the visible top-left label area; synthetic widgets intentionally overlap.
  await page.locator(".layout-widget").first().click({position:{x:8,y:8}});
  console.log("PR90_WIDGET_EDIT:SELECTED");
  const placement = page.locator(".layout-inspector-grid");
  const width = placement.getByLabel("寬", {exact:true});
  await width.click();
  await width.press("ControlOrMeta+A");
  await width.pressSequentially("400");
  await expect(width).toHaveValue("400");
  // Editing is still local, so no partial geometry or server write occurs.
  expect(state.writes).toHaveLength(0);
  await width.press("Enter");
  await expect(width).toHaveValue("400");

  const height = placement.getByLabel("高", {exact:true});
  await height.click();
  await height.press("ControlOrMeta+A");
  await height.pressSequentially("150");
  await height.press("Tab");
  await expect(height).toHaveValue("150");
  console.log("PR90_WIDGET_EDIT:SIZES_COMMITTED");

  await width.click();
  await width.press("ControlOrMeta+A");
  await width.pressSequentially("800");
  await width.press("Escape");
  await expect(width).toHaveValue("400");

  const x = placement.getByLabel("X", {exact:true});
  await x.fill("100");
  await x.press("Enter");
  const y = placement.getByLabel("Y", {exact:true});
  await y.fill("70");
  await y.press("Tab");
  expect(state.writes).toHaveLength(0);
  console.log("PR90_WIDGET_EDIT:GEOMETRY_COMMITTED");

  await save(page).click();
  await expect(page.getByText("Dashboard 版面已儲存。", {exact:true})).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].profiles[0].widgets[0]).toMatchObject({
    x:100, y:70, width:400, height:150,
  });
  expect(state.writes[0].profiles[0].widgets).toHaveLength(3);
  expect(state.legacy).toEqual([]);
  console.log("PR90_WIDGET_EDIT:SAVED");

  // Exercise the editor's explicit, revision-aware reload path rather than
  // a whole-page navigation, which is covered by separate navigation tests.
  page.once("dialog", dialog => void dialog.accept());
  await page.getByRole("button", {name:"重新載入版型與版本", exact:true}).click();
  console.log("PR90_WIDGET_EDIT:RELOAD_CLICKED");
  await expect(page.getByText("固定合成文字", {exact:true})).toBeVisible();
  // Click the visible top-left label area; synthetic widgets intentionally overlap.
  await page.locator(".layout-widget").first().click({position:{x:8,y:8}});
  console.log("PR90_WIDGET_EDIT:RESELECTED");
  await expect(page.locator(".layout-inspector-grid").getByLabel("寬", {exact:true})).toHaveValue("400");
  await expect(page.locator(".layout-inspector-grid").getByLabel("高", {exact:true})).toHaveValue("150");
  console.log("PR90_WIDGET_EDIT:RELOADED_ASSERTED");
});

test("layout conflict preserves local draft locks saving and only explicit reload takes another administrator's layout", async ({ page }) => {
  const state = await setup(page); await page.goto("/designer/dashboards/1/layout");
  await page.getByLabel("畫布寬度", { exact: true }).fill("2000"); state.conflict = true; await save(page).click();
  await expect(page.getByText(/QUERY_SOURCE_VERSION_CONFLICT/)).toBeVisible(); await expect(page.getByLabel("畫布寬度", { exact: true })).toHaveValue("2000"); await expect(save(page)).toBeDisabled();
  state.profiles[0]!.canvasWidth = 2048; state.revision++; state.conflict = false;
  expect(state.writes).toHaveLength(1); page.once("dialog", d => void d.accept()); await page.getByRole("button", { name: "重新載入版型與版本", exact: true }).click();
  await expect(page.getByLabel("畫布寬度", { exact: true })).toHaveValue("2048"); expect(state.writes).toHaveLength(1); expect(state.legacy).toEqual([]);
});

test("version changes while reading layout cannot pair old geometry with newer write authority", async ({ page }) => {
  const state = await setup(page); state.race = true;
  await page.goto("/designer/dashboards/1/layout"); await expect(page.getByText("固定合成文字", { exact: true })).toBeVisible();
  await expect(page.getByText(/QUERY_SOURCE_VERSION_CONFLICT/)).toBeVisible(); await expect(save(page)).toBeDisabled(); expect(state.writes).toEqual([]);
});

for (const pending of [false, true]) test(`${pending ? "pending" : "disabled"} source keeps Widget identity and blocks unsafe save`, async ({ page }) => {
  const state = await setup(page); state.pending = pending; state.sourceEnabled = pending;
  await page.goto("/designer/dashboards/1/layout"); await expect(page.getByText(/Widget 引用來源不可用：WARD/)).toBeVisible();
  await expect(save(page)).toBeDisabled(); expect(state.profiles[0]!.widgets[1]).toMatchObject({ sourceKey: "NAME", config: { dataSourceKey: "WARD" } }); expect(state.writes).toHaveLength(0); expect(state.legacy).toHaveLength(0);
});

test("management flag off or missing trusted version permits only saved-layout viewing with no Legacy writer", async ({ page }) => {
  const state = await setup(page); state.disabled = true; await page.goto("/designer/dashboards/1/layout");
  await expect(page.getByText("固定合成文字", { exact: true })).toBeVisible(); await expect(page.getByText(/新版資料來源管理功能旗標關閉/)).toBeVisible(); await expect(save(page)).toBeDisabled();
  state.disabled = false; state.missingVersion = true; page.once("dialog", d => void d.accept()); await page.getByRole("button", { name: "重新載入版型與版本", exact: true }).click();
  await expect(page.getByText("固定合成文字", { exact: true })).toBeVisible(); await expect(save(page)).toBeDisabled(); expect(state.writes).toEqual([]); expect(state.legacy).toEqual([]);
});


test("global typography writes only on explicit save, preserves legacy layout, and table sizes are independent", async ({page}) => {
 const state=await setup(page);
 await page.goto("/designer/dashboards/1/layout");
 await expect(page.getByText("固定合成文字",{exact:true})).toBeVisible();
 const global=page.locator(".layout-typography-global");
 await global.getByLabel("字型").selectOption('"Microsoft JhengHei", sans-serif');
 await global.getByLabel("字重").selectOption("600");
 await global.getByLabel("字體顏色").fill("#123456");
 await global.getByLabel("全域字體大小（px）").fill("30");
 await global.getByLabel("全域字體大小（px）").press("Enter");
 expect(state.writes).toHaveLength(0);
 await save(page).click();
 await expect(page.getByText("Dashboard 版面已儲存。",{exact:true})).toBeVisible();
 const saved=state.writes[0].profiles[0];
 expect(saved.config.retained).toBe(true);
 expect(saved.config.fontSize).toBe(30);
 expect(saved.widgets).toHaveLength(3);
 for(const widget of saved.widgets){
  expect(widget.fontSize).toBe(30);
  expect(widget.config.fontFamily).toBe('"Microsoft JhengHei", sans-serif');
  expect(widget.config.fontWeight).toBe(600);
 }
 expect(saved.widgets[2].config.retainedTable).toBe(true);
 expect(saved.widgets[2].config.tableHeaderTextColor).toBe("#123456");
 expect(saved.widgets[2].config.textColor).toBe("#123456");
 expect(state.legacy).toEqual([]);
});


test("activated Query-only layout uses admin preview without permitting a legacy whole-layout save",async({page})=>{
  const state=await setup(page);
  state.chartActivated=true;
  await page.goto("/designer/dashboards/1/layout");
  await expect(page.getByText("固定合成文字",{exact:true})).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(page.getByText(/此 Dashboard 已啟用/)).toBeVisible();
  expect(state.legacy).toEqual([]);
});

test("suspended CHART has no creation entry, projection or destructive layout save",async({page})=>{
 const state=await setup(page,true);state.chartCreateAllowed=true;state.chartLayoutAllowed=true;
 (state.profiles[0]!.widgets as unknown[]).push({...state.profiles[0]!.widgets[0]!,id:88,widgetType:"CHART",title:"歷史圖表",config:{privateMarker:"NEVER_RENDER_RAW"}});
 const calls:string[]=[];page.on("request",r=>{if(r.url().includes("/charts/v1"))calls.push(r.url());});
 await page.goto("/designer/dashboards/1/layout");
 await expect(page.getByText("固定合成文字",{exact:true})).toBeVisible();
 await expect(page.getByText(/此 Dashboard 已載入受控 CHART 歷史資料/)).toBeVisible();
 await expect(page.getByRole("region",{name:"圖表設計草稿"})).toHaveCount(0);
 await expect(page.getByText("合成圖表實測區")).toHaveCount(0);
 await expect(page.locator(".layout-widget-readonly")).toHaveCount(0);
 await expect(page.getByText("NEVER_RENDER_RAW")).toHaveCount(0);
 await expect(save(page)).toBeDisabled();
 page.once("dialog",dialog=>void dialog.accept());await page.getByRole("button",{name:"刪除版型",exact:true}).click();
 await expect(save(page)).toBeDisabled();
 expect(calls).toEqual([]);expect(state.writes).toEqual([]);
});

test("dashboard designer shares control appearance without altering stored widget geometry",async({page})=>{
 const state=await setup(page),original=structuredClone(state.profiles);
 await page.goto("/designer/dashboards/1/layout");
 await expect(page.getByText("固定合成文字",{exact:true})).toBeVisible();
 for(const control of [page.getByLabel("畫布寬度",{exact:true}),page.locator(".layout-sidebar > select"),save(page)]){
  await expect(control).toHaveCSS("border-radius","9px");
  await expect(control).toHaveCSS("min-height","44px");
 }
 await expect(save(page)).toHaveCSS("background-color","rgb(23, 32, 51)");
 expect(state.profiles).toEqual(original);expect(state.writes).toHaveLength(0);
});
