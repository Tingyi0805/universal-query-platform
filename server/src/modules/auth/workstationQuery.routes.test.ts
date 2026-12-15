import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createWorkstationQueryRouter } from "./workstationQuery.routes.js";
import { workstationSessions } from "./workstationSession.repository.js";
import {workstationQueryDefaults,type QueryDefaults} from "./workstationQueryDefaults.js";
import {defaultRefresh,resolveRefresh} from "./workstationRefreshPolicy.js";
import {defaultFullscreen,resolveFullscreen} from "./workstationFullscreenPolicy.js";
import { credentialCookie, sessionCookie } from "./workstationCookies.js";
import { createQueryDelivery, defaultQueryDeliveryDependencies, QueryDeliveryError } from "../queryDefinition/queryDelivery.js";
import { defaultQueryRuntimeDependencies } from "../queryDefinition/queryRuntime.routes.js";
import { hierarchyRouteDependencies } from "../queryDefinition/queryHierarchy.routes.js";
import { hierarchyFixture } from "../queryDefinition/queryHierarchy.testFixture.js";
const credential = `12345678-1234-4234-8234-123456789abc.${Buffer.alloc(32, 7).toString("base64url")}`;
const token = `12345678-1234-4234-8234-123456789abd.${Buffer.alloc(32, 8).toString("base64url")}`;
async function fixture(run: (f: { state: { active: boolean; phase: string; successes: number; failures: number; executes: number; generation:string; prefs:QueryDefaults; writes:number[] };
  request: (path: string, method?: string, cookie?: string, body?:unknown) => Promise<Response> }) => Promise<void>, master = false) {
  const state = { active: true, phase: "", successes: 0, failures: 0, executes: 0,generation:"2",prefs:{available:true,device:{mode:"PERSONAL_FIRST",queryId:4,revision:1},personalQueryId:null} as QueryDefaults,writes:[] as number[] };
  const hierarchy=hierarchyFixture();hierarchy.state.managerApproved=true;hierarchy.state.pinApproved=true;
  if(master){const g=hierarchy.state.graph;g.nodes[0]!.layout="MASTER_DETAIL";g.nodes.push({...g.nodes[1]!,id:"detailB",queryId:3});g.edges.push({...g.edges[0]!,id:"openB",to:"detailB",trigger:"MORE"});}

  const sessions = { ...workstationSessions, read: async () => state.active ? {
    workstationId: 7, credentialVersion: 1, generation: state.generation, userId: 8, username: "synthetic", displayName: "Synthetic",
    tokenVersion: 1, pinVersion: 1, permissions: ["VIEW_QUERY", "EXECUTE_QUERY"], sessionId: "B", authMethod: "PIN" as const,
  } : null };
  const query = { id: 4, datasetId: 7, name: "Rooms", code: "ROOMS", isPublished: true, isActive: true, isArchived: false, canView: true, canExecute: true };
  const delivery = createQueryDelivery({ ...defaultQueryDeliveryDependencies,
    access: async () => query as never, accessRevision: async () => "1", reports: async () => [],
    dataset: async () => ({ id: 7, dataSourceId: 1, isActive: true, isArchived: false, sqlText: "SELECT ROOM" }) as never,
    snapshot: async () => ({ datasetId: 7, definitionVersion: "0000000000000001", sensitivityVersion: "1", patientAuditVersion: "0",
      policy: { state: "CONFIRMED", version: "1", rules: [{ columnName: "ROOM", mode: "NONE" }] },
      patientAudit: { configured: false, enabled: false, patientKeyColumn: null } }),
    pinPolicy: async () => [{ ColumnName: "ROOM", SensitivityType: "OTHER", Version: "1" }],
    execute: async () => { state.executes++; if (state.phase === "sql") state.active = false;
      return { columns: [{ name: "ROOM" }, { name: "SECRET" }], rows: [{ ROOM: "R1", SECRET: "NEVER-DELIVER" }], rowCount: 1, truncated: false, elapsedMs: 1 }; },
  });
  const app = express(); app.use(express.json());
  app.use(createWorkstationQueryRouter(sessions, { ...defaultQueryRuntimeDependencies, delivery,
    listAccessibleQueries: async () => [query,{...query,id:2,showInPortal:false}] as never, listDatasetParameters: async () => [], startAudit: async () => 1,
    finalizeDeliveryAudit: async (_id, _stats, validate) => {
      if (state.phase === "audit") state.active = false;
      await validate({} as never); state.successes++;
      if (state.phase === "after-audit") state.active = false;
    }, completeAuditFailure: async () => { state.failures++; },
  },undefined,{...hierarchyRouteDependencies,store:hierarchy.deps.store,service:hierarchy.pinService},{...workstationQueryDefaults,
    read:async()=>structuredClone(state.prefs),readDevice:async()=>structuredClone(state.prefs.device),
    saveFullscreen:async(_station,user,enabled,validate)=>{await validate({} as never);if(state.prefs.device.fullscreenPolicy?.mode==="FIXED")throw new QueryDeliveryError("PIN_FULLSCREEN_FIXED",403);assert.equal(user,8);state.prefs.personalFullscreen=enabled;return resolveFullscreen(state.prefs.device.fullscreenPolicy??defaultFullscreen,enabled);},
    saveRefresh:async(_station,user,seconds,validate)=>{await validate({} as never);if(state.prefs.device.refreshPolicy?.mode==="FIXED")throw new QueryDeliveryError("PIN_REFRESH_FIXED",403);assert.equal(user,8);state.prefs.personalRefresh=seconds;await validate({} as never);return resolveRefresh(state.prefs.device.refreshPolicy??defaultRefresh,seconds);},
    savePersonal:async(userId,queryId,validate,executionMode)=>{await validate({} as never);state.prefs.personalQueryId=queryId;state.prefs.personalExecutionMode=executionMode;state.writes.push(userId);await validate({} as never);}
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof QueryDeliveryError ? error.status : 503).json({ error: { code: "REFUSED" } });
  });
  const server = createServer(app); await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try { await run({ state, request: (path, method = "GET", cookie = `${credentialCookie}=${credential}; ${sessionCookie}=${token}`,body:unknown={values:{}}) => fetch(base + path, {
    method, headers: { "content-type": "application/json", cookie }, ...(method === "POST"||method==="PUT"||method==="DELETE" ? { body: JSON.stringify(body) } : {}),
  }) }); } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
}
test("PIN query HTTP uses existing delivery masking and exposes only permitted runtime endpoints", () => fixture(async f => {
  const response = await f.request("/4/execute", "POST"); assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result.rows, [{ ROOM: "R1" }]); assert.equal(f.state.successes, 1);
  for (const path of ["/4/export/csv", "/4/export/excel", "/4/favorite", "/contexts"]) assert.equal((await f.request(path, "POST")).status, 403);
  assert.equal((await f.request("/4", "GET", "")).status, 401);
}));
test("PIN revocation during SQL, final Audit and after Audit suppresses all old rows", () => fixture(async f => {
  for (const phase of ["sql", "audit", "after-audit"]) {
    f.state.active = true; f.state.phase = phase;
    const response = await f.request("/4/execute", "POST"); assert.equal(response.status, 401);
    assert.ok(!(await response.text()).includes("NEVER-DELIVER"));
  }
  assert.equal(f.state.failures, 3);
}));

test("PIN HTTP exposes hierarchy runtime only, hidden child absent in launcher, changed generation cannot use old context",()=>fixture(async f=>{
  const list=await f.request("/");assert.equal(list.status,200);
  assert.deepEqual((await list.json()).queries.map((q:any)=>q.id),[4]);
  for(const path of ["/1/hierarchy/configuration","/1/hierarchy/options"])assert.equal((await f.request(path)).status,403);
  assert.equal((await f.request("/1/hierarchy/configuration","PUT",undefined,{})).status,403);
  assert.equal((await f.request("/1/hierarchy/contexts","POST","")).status,401);
  const capability=await f.request("/1/hierarchy/capabilities");assert.equal(capability.status,200);assert.equal((await capability.json()).available,true);
  const created=await f.request("/1/hierarchy/contexts","POST");assert.equal(created.status,200);
  const root=await created.json() as any;
  assert.equal(root.depth,1);
  const child=await f.request(`/1/hierarchy/contexts/${root.contextId}/navigate`,"POST",undefined,{edge:"open",rowRef:root.rowRefs[0]});
  assert.equal(child.status,200);assert.equal((await child.json()).depth,2);
  f.state.generation="3";
  const old=await f.request(`/1/hierarchy/contexts/${root.contextId}/back`,"POST",undefined,{});
  assert.equal(old.status,404);assert.doesNotMatch(await old.text(),/rowRefs|王○/);
}));

test("PIN defaults use only verified actor and visible authorized root queries; fixed mode denies direct routes",()=>fixture(async f=>{
 const first=await f.request("/");assert.equal(first.status,200);
 const payload=await first.json();assert.equal(payload.defaults.defaultQueryId,4);assert.equal(payload.workstationId,7);assert.equal(payload.defaults.deviceFontSize,"medium");
 assert.equal((await f.request("/default","PUT","",{queryId:4})).status,401);
 assert.equal((await f.request("/default","PUT",undefined,{queryId:4,userId:99})).status,400);
 assert.equal((await f.request("/default","PUT",undefined,{queryId:2})).status,403);
 assert.deepEqual(f.state.writes,[]);
 assert.equal((await f.request("/default","PUT",undefined,{queryId:4,executionMode:"INVALID"})).status,400);
 assert.equal((await f.request("/default","PUT",undefined,{queryId:4,executionMode:"HIERARCHY"})).status,200);
 assert.equal((await (await f.request("/")).json()).defaults.defaultExecutionMode,"HIERARCHY");
 assert.equal(f.state.executes,0);
 assert.deepEqual(f.state.writes,[8]);assert.equal(f.state.prefs.personalQueryId,4);
 assert.equal((await f.request("/default","PUT",undefined,{queryId:null})).status,200);
 assert.equal(f.state.prefs.personalQueryId,null);
 f.state.prefs.device={mode:"FIXED",queryId:4,revision:2};
 assert.equal((await f.request("/default","PUT",undefined,{queryId:4})).status,403);
 for(const [path,method] of [["/2","GET"],["/2/execute","POST"],["/1/hierarchy/capabilities","GET"]])assert.equal((await f.request(path!,method)).status,403);
 assert.equal((await f.request("/4/execute","POST")).status,200);
 f.state.prefs.device.queryId=null;
 const noDefault=await f.request("/");assert.equal(noDefault.status,200);assert.deepEqual((await noDefault.json()).queries,[]);
 assert.equal((await f.request("/4/execute","POST")).status,403);
}));

test("PIN device page policy derives from verified workstation and rejects bypass by requested size",()=>fixture(async f=>{
 f.state.prefs.device.pagePolicy={mode:"FIXED",pageSize:15};
 const list=await f.request("/");assert.deepEqual((await list.json()).defaults.devicePagePolicy,{mode:"FIXED",pageSize:15});
 const created=await f.request("/1/hierarchy/contexts","POST");assert.equal(created.status,200);
 const root=await created.json() as any;assert.equal(root.pagination.pageSize,15);assert.equal(root.pageSizeFixed,true);
 const changed=await f.request(`/1/hierarchy/contexts/${root.contextId}/page`,"POST",undefined,{page:1,pageSize:100});
 assert.equal(changed.status,200);assert.equal((await changed.json()).pagination.pageSize,15);
}));

test("PIN refresh preference is session-owned and fixed device prevents personal override",()=>fixture(async f=>{
 const initial=await (await f.request("/")).json();assert.equal(initial.defaults.refresh.seconds,0);
 assert.equal((await f.request("/refresh","PUT","",{seconds:60})).status,401);
 assert.equal((await f.request("/refresh","PUT",undefined,{seconds:1})).status,400);
 assert.equal((await f.request("/refresh","PUT",undefined,{seconds:60,userId:99})).status,400);
 const saved=await f.request("/refresh","PUT",undefined,{seconds:60});assert.equal(saved.status,200);assert.equal((await saved.json()).refresh.seconds,60);
 assert.equal((await (await f.request("/")).json()).defaults.refresh.personal,60);
 f.state.prefs.device.refreshPolicy={mode:"FIXED",seconds:120};assert.equal((await f.request("/refresh","PUT",undefined,{seconds:30})).status,403);
 assert.equal((await (await f.request("/")).json()).defaults.refresh.seconds,120);
}));

test("fullscreen preference is session-owned and fixed device prevents override",()=>fixture(async f=>{
 assert.equal((await f.request("/fullscreen","PUT","",{enabled:true})).status,401);
 assert.equal((await f.request("/fullscreen","PUT",undefined,{enabled:1})).status,400);
 assert.equal((await f.request("/fullscreen","PUT",undefined,{enabled:true,userId:99})).status,400);
 const saved=await f.request("/fullscreen","PUT",undefined,{enabled:true});assert.equal(saved.status,200);assert.equal((await saved.json()).fullscreen.enabled,true);
 f.state.prefs.device.fullscreenPolicy={mode:"FIXED",enabled:false};assert.equal((await f.request("/fullscreen","PUT",undefined,{enabled:true})).status,403);
 assert.equal((await (await f.request("/")).json()).defaults.fullscreen.enabled,false);
}));


test("PIN master-detail HTTP delivers authorized leaf panels and rejects stale sessions",()=>fixture(async f=>{
 const created=await f.request("/1/hierarchy/contexts","POST");assert.equal(created.status,200);
 const root=await created.json() as any;assert.equal(root.layout,"MASTER_DETAIL");
 const path=`/1/hierarchy/contexts/${root.contextId}/master`;
 const body={rowRef:root.rowRefs[0]};
 const selected=await f.request(path,"POST",undefined,body);assert.equal(selected.status,200);
 const result=await selected.json();assert.deepEqual(result.panels.map((p:any)=>p.id),["open","openB"]);
 assert.ok(result.panels.every((p:any)=>p.result.rows.length===1));
 const paged=await f.request(path,"POST",undefined,{...body,panelId:"openB",page:2});assert.equal(paged.status,200);
 assert.deepEqual((await paged.json()).panels.map((p:any)=>p.pagination.page),[1,2]);
 const anonymous=await f.request(path,"POST","",body);assert.equal(anonymous.status,401);
 f.state.generation="3";
 const old=await f.request(path,"POST",undefined,body);assert.equal(old.status,404);assert.doesNotMatch(await old.text(),/rowRefs|王○/);
},true));
