import test from "node:test";
import assert from "node:assert/strict";
import {graph,hierarchyFixture} from "./queryHierarchy.testFixture.js";
import {parseHierarchyGraph,hierarchyPageSchema} from "./queryHierarchy.contract.js";
test("bounded graph rejects cycles, duplicates, unknown fields, ambiguous row triggers and unsafe column names",()=>{
 for(const edit of [(g:any)=>g.nodes.push(g.nodes[0]),(g:any)=>g.edges.push({...g.edges[0],id:"loop",from:"detail",to:"root"}),
  (g:any)=>g.extra=true,(g:any)=>g.nodes[0].orderBy=["ID;DROP"],(g:any)=>g.edges.push({...g.edges[0],id:"second"})]){
  const g=graph();edit(g);assert.throws(()=>parseHierarchyGraph(g));}
 assert.throws(()=>hierarchyPageSchema.parse({page:1,sort:{column:"NAME",direction:"ASC"}}));
});
test("root, child, real page controls and back use server-owned values and new row references",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"owner",{},f.identity,f.meta);
 assert.equal(r.result.rows[0].NAME,"王○");assert.equal(r.actions[0].columnKey,null);assert(!JSON.stringify(r).includes('"bindings"'));
 const child:any=await f.service.act(1,r.contextId,"owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta);
 assert.equal(child.query.name,"子層");assert.equal(child.layout,"CARDS");assert.equal(f.state.pages[1]!.values.KEY,11);assert.deepEqual(Object.keys(f.state.pages[1]!.values),["KEY"]);
 const page:any=await f.service.act(1,r.contextId,"owner",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:2})},f.meta);assert.equal(page.pagination.page,2);
 const back:any=await f.service.act(1,r.contextId,"owner",f.identity,{kind:"BACK"},f.meta);assert.equal(back.depth,1);assert.equal(back.pagination.page,1);assert.notEqual(back.rowRefs[0],r.rowRefs[0]);
 assert.equal(f.state.successes,4);assert.equal(f.state.pages.length,4);
});
test("unauthorized child never inherits parent access and its SQL is never executed",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);f.state.denied=2;
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta));assert.equal(f.state.pages.length,1);
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"BACK"},f.meta),/HIERARCHY_CONTEXT_NOT_FOUND/);
});
for(const kind of ["revision","definition","configuration","queryRevision","tokenVersion"] as const)test(`${kind} drift rejects saved contexts before additional delivery`,async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 if(kind==="tokenVersion")f.state.tokenVersion++;else f.state[kind]+="changed";
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));assert.equal(f.state.pages.length,1);
});
test("masked/hidden mappings, incomplete child bindings and PIN assurance are rejected",async()=>{
 for(const flag of ["masked","hidden","pin"] as const){const f=hierarchyFixture();f.state[flag]=true;await assert.rejects(f.service.validate(1,graph(),f.identity));assert.equal(f.state.pages.length,0);}
 const f=hierarchyFixture(),g=graph();g.edges[0]!.bindings=[];await assert.rejects(f.service.validate(1,g,f.identity),/HIERARCHY_PARAMETER_MAPPING_INVALID/);
});
test("foreign owner/root and old-page or forged row references cannot navigate",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 for(const [root,owner] of [[1,"b"],[2,"a"]] as const)await assert.rejects(f.service.act(root,r.contextId,owner,f.identity,{kind:"BACK"},f.meta),/NOT_FOUND/);
 await f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:2})},f.meta);
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta),/ROW_REFERENCE_INVALID/);
});
test("expired context, database failure, Audit failure and final revoke do not return data",async()=>{
 for(const failure of ["expiry","db","audit","revoke"]){const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
  if(failure==="expiry")f.state.now+=120001;if(failure==="db")f.state.dbFail=true;if(failure==="audit")f.state.auditFail=true;if(failure==="revoke")f.state.afterPage=()=>{f.state.denied=1;};
  await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));assert.equal(f.state.successes,1);
 }
});
test("parallel navigation fails closed; DELETE tombstones an in-flight response",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);let release!:()=>void,started!:()=>void;
 const ready=new Promise<void>(r=>{started=r;});f.state.hold=()=>{started();return new Promise<void>(r=>{release=r;});};
 const pending=f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta);await ready;
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"BACK"},f.meta),/CONTEXT_BUSY/);
 await f.service.act(1,r.contextId,"a",f.identity,{kind:"DELETE"},f.meta);release();await assert.rejects(pending);assert.equal(f.state.successes,1);
});
test("three levels are independently opened and audited; back re-fetches each layer",async()=>{
 const f=hierarchyFixture();f.state.graph.nodes.push({...f.state.graph.nodes[1]!,id:"leaf",queryId:3});f.state.graph.edges.push({...f.state.graph.edges[0]!,id:"leafOpen",from:"detail",to:"leaf"});
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 const leaf:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"leafOpen",rowRef:child.rowRefs[0]},f.meta);
 assert.equal(leaf.depth,3);assert.equal(f.state.pages[2]!.queryId,3);
 const back:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"BACK"},f.meta);assert.equal(back.depth,2);assert.equal(f.state.pages[3]!.queryId,2);assert.equal(f.state.successes,4);
});
test("restored graph content cannot revive a context after its ROWVERSION advanced",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 f.state.revision="2".repeat(16);f.state.graph.edges[0]!.label="B";f.state.revision="3".repeat(16);f.state.graph.edges[0]!.label="明細";
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));
});

test("an unvisited child's changed parameter contract cannot be silently coerced on first navigation",async()=>{
 const f=hierarchyFixture(),root:any=await f.service.create(1,"a",{},f.identity,f.meta);f.state.parameterType="STRING";
 await assert.rejects(f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta),/HIERARCHY_AUTHORIZATION_CHANGED/);
 assert.equal(f.state.pages.length,1);
});

test("masked column keys cannot become a SQL filter or sort even when the browser knows the ordinal",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:1,sort:{column:"c1",direction:"ASC"}})},f.meta),/HIERARCHY_COLUMN_KEY_INVALID/);
 assert.equal(f.state.pages.length,1);
});

test("derived numeric keys reject floating/unsafe values; exact BIGINT STRING keys are never Number-repaired",async()=>{
 for(const key of [0.1,9007199254740992]){const f=hierarchyFixture();f.state.parentKey=key;const r:any=await f.service.create(1,"a",{},f.identity,f.meta);
  await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta),/BINDING_PRECISION/);assert.equal(f.state.pages.length,1);}
 const f=hierarchyFixture();f.state.parentKey="9007199254740993";f.state.parameterType="STRING";f.state.graph.edges[0]!.bindings[0]!.type="STRING";
 const r:any=await f.service.create(1,"a",{},f.identity,f.meta);await f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta);
 assert.equal(f.state.pages[1]!.values.KEY,"9007199254740993");
});


test("manager-approved hierarchy supports parent/child mappings without requiring legacy field policy",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 assert.equal(root.columns[0].canFilter,true);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(child.depth,2);assert.equal(f.state.pages[1]!.values.KEY,11);assert.equal(f.state.successes,2);
 f.state.denied=2;
 await assert.rejects(f.service.act(1,root.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));
 assert.equal(f.state.pages.length,2);
});

test("explicitly approved PIN hierarchy can navigate and cannot administer or reuse another session context",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;f.state.pinApproved=true;f.state.pin=true;
 await assert.rejects(f.service.create(1,"jwt",{},f.identity,f.meta),/PIN_HIERARCHY_NOT_VERIFIED/);
 await assert.rejects(f.pinService.validate(1,graph(),f.identity),/FORBIDDEN/);
 const root:any=await f.pinService.create(1,"pin-A",{},f.identity,f.meta);
 const child:any=await f.pinService.act(1,root.contextId,"pin-A",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(child.depth,2);assert.equal(f.state.successes,2);
 await assert.rejects(f.pinService.act(1,root.contextId,"pin-B",f.identity,{kind:"BACK"},f.meta),/CONTEXT_NOT_FOUND/);
 f.state.pinGeneration="2";
 await assert.rejects(f.pinService.act(1,root.contextId,"pin-A",f.identity,{kind:"BACK"},f.meta));
 assert.equal(f.state.successes,2);
});
test("a child without independent PIN approval never executes; a switch during delivery cannot expose old rows",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;f.state.pinApproved=true;f.state.pin=true;
 const root:any=await f.pinService.create(1,"a",{},f.identity,f.meta);f.state.pinDenied=2;
 await assert.rejects(f.pinService.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta));
 assert.equal(f.state.pages.length,1);
 f.state.pinDenied=0;const next:any=await f.pinService.create(1,"a",{},f.identity,f.meta);
 f.state.afterPage=()=>{f.state.pinGeneration="3";};
 await assert.rejects(f.pinService.act(1,next.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));
 assert.equal(f.state.successes,2);
});

test("PIN hierarchy uses verified device idle duration and renews only after an authorized hierarchy action",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;f.state.pinApproved=true;f.state.pin=true;f.state.pinIdleSeconds=300;
 const root:any=await f.pinService.create(1,"pin-A",{},f.identity,f.meta);
 assert.equal(Date.parse(root.expiresAtUtc)-f.state.now,300000);
 f.state.now+=121000;
 const child:any=await f.pinService.act(1,root.contextId,"pin-A",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(child.depth,2);assert.equal(Date.parse(child.expiresAtUtc)-f.state.now,300000);
 f.state.now+=300001;
 await assert.rejects(f.pinService.act(1,root.contextId,"pin-A",f.identity,{kind:"BACK"},f.meta),/CONTEXT_NOT_FOUND|CONTEXT_EXPIRED/);
 assert.equal(f.state.successes,2);
});

test("new hierarchy opens reuse the saved structural contract after compatible reapproval, but old live context fails closed",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;
 const root:any=await f.service.create(1,"owner",{},f.identity,f.meta);
 f.state.definition="d2";f.state.queryRevision="q2";
 await assert.rejects(f.service.act(1,root.contextId,"owner",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta),/AUTHORIZATION_CHANGED/);
 const renewed:any=await f.service.create(1,"owner",{},f.identity,f.meta);
 const child:any=await f.service.act(1,renewed.contextId,"owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:renewed.rowRefs[0]},f.meta);
 assert.equal(child.depth,2);
});
for(const change of ["source","sql","column","permission"] as const)test(`new hierarchy opens reject changed ${change} contract or authorization`,async()=>{
 const f=hierarchyFixture();await f.service.create(1,"owner",{},f.identity,f.meta);
 if(change==="source")f.state.configuration="s2";
 if(change==="sql")f.state.sqlSuffix=" WHERE ID > 1";
 if(change==="column")f.state.hidden=true;
 if(change==="permission")f.state.denied=1;
 await assert.rejects(f.service.create(1,"owner",{},f.identity,f.meta));
 assert.equal(f.state.successes,1);
});
test("compatible root renewal does not accept an altered child parameter contract",async()=>{
 const f=hierarchyFixture();await f.service.create(1,"owner",{},f.identity,f.meta);f.state.parameterType="STRING";
 const next:any=await f.service.create(1,"owner",{},f.identity,f.meta);
 await assert.rejects(f.service.act(1,next.contextId,"owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:next.rowRefs[0]},f.meta),/AUTHORIZATION_CHANGED/);
});

test("PIN page policy: inherit layer sizes, default override, fixed enforcement and back retains adjustment",async()=>{
 for(const mode of ["INHERIT","DEFAULT","FIXED"] as const){
  const f=hierarchyFixture();f.state.pin=true;f.state.pinApproved=true;f.state.managerApproved=true;
  f.state.pinPagePolicy=mode==="INHERIT"?{mode,pageSize:null}:{mode,pageSize:10};
  const root:any=await f.pinService.create(1,"owner",{},f.identity,f.meta);
  assert.equal(root.pagination.pageSize,mode==="INHERIT"?2:10);assert.equal(root.pageSizeFixed,mode==="FIXED");
  const updated:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:1,pageSize:5})},f.meta);
  assert.equal(updated.pagination.pageSize,mode==="FIXED"?10:5);
  const child:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:updated.rowRefs[0]},f.meta);
  assert.equal(child.pagination.pageSize,mode==="INHERIT"?1:10);
  const back:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"BACK"},f.meta);
  assert.equal(back.pagination.pageSize,mode==="FIXED"?10:5);
  f.state.pinPagePolicy={mode:"FIXED",pageSize:15};
  await assert.rejects(f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta),/PIN_SESSION_INVALID/);
  assert.equal(f.state.pages.length,4);
 }
});

test("refresh renews current layer witness and returns to changed ancestor without delivering stale child",async()=>{
 const f=hierarchyFixture();f.state.pin=true;f.state.pinApproved=true;f.state.managerApproved=true;
 const root:any=await f.pinService.create(1,"owner",{},f.identity,f.meta);
 f.state.rootWitness="4:"+"a".repeat(64);
 const refreshed:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"REFRESH"},f.meta);
 assert.equal(refreshed.depth,1);assert.notEqual(refreshed.rowRefs[0],root.rowRefs[0]);
 const child:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:refreshed.rowRefs[0]},f.meta);
 f.state.childWitness="4:"+"b".repeat(64);
 const next:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"REFRESH"},f.meta);
 assert.equal(next.depth,2);assert.notEqual(next.rowRefs[0],child.rowRefs[0]);
 f.state.rootWitness="4:"+"c".repeat(64);const before=f.state.pages.filter(p=>p.queryId===2).length;
 const recovered:any=await f.pinService.act(1,root.contextId,"owner",f.identity,{kind:"REFRESH"},f.meta);
 assert.equal(recovered.depth,1);assert.equal(recovered.recoveredAncestor,true);assert.notEqual(recovered.rowRefs[0],refreshed.rowRefs[0]);
 assert.equal(f.state.pages.filter(p=>p.queryId===2).length,before);
});

test("DETAIL uses the same validated graph, authorized delivery and navigation as existing layouts",async()=>{
 const f=hierarchyFixture();
 f.state.graph.nodes[1]!.layout="DETAIL";
 assert.equal(parseHierarchyGraph(f.state.graph).nodes[1]!.layout,"DETAIL");
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const detail:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(detail.layout,"DETAIL");
 assert.equal(detail.result.rows[0].NAME,"王○");
 assert.equal(f.state.pages[1]!.values.KEY,11);
 f.state.denied=2;
 await assert.rejects(f.service.act(1,root.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta));
 assert.equal(f.state.successes,2);
});

function masterFixture(){
 const f=hierarchyFixture();const g=f.state.graph;
 g.nodes[0]!.layout="MASTER_DETAIL";g.nodes[1]!.layout="DETAIL";
 g.nodes.push({...g.nodes[1]!,id:"treatments",queryId:3,layout:"TABLE"});
 g.edges.push({...g.edges[0]!,id:"treatments",to:"treatments",trigger:"MORE"});
 return f;
}
test("master detail returns bounded sibling panels from the selected server row; no child handles or parameters",async()=>{
 const f=masterFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const response=await f.service.master(1,r.contextId,"a",f.identity,r.rowRefs[0],f.meta);
 assert.equal(response.contextId,r.contextId);
 assert.deepEqual(response.panels.map(p=>[p.id,p.layout]),[["open","DETAIL"],["treatments","TABLE"]]);
 assert.deepEqual(f.state.pages.filter(p=>p.queryId!==1).map(p=>[p.queryId,p.values.KEY]),[[2,11],[3,11]]);
 assert.equal(f.state.successes,3);
 assert(!JSON.stringify(response).includes('"rowRefs"'));assert(!JSON.stringify(response).includes('"bindings"'));
 const next:any=await f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:2})},f.meta);
 assert.equal(next.depth,1);assert.equal(next.layout,"MASTER_DETAIL");assert.equal(next.pagination.page,2);
 await assert.rejects(f.service.master(1,r.contextId,"a",f.identity,r.rowRefs[0],f.meta),/ROW_REFERENCE_INVALID/);
});
test("master detail rejects non-leaf panels and graphs without panels",()=>{
 const f=masterFixture();const g=structuredClone(f.state.graph);g.edges=[];
 assert.throws(()=>parseHierarchyGraph(g));
 const nested=structuredClone(f.state.graph);
 nested.nodes.push({...nested.nodes[1]!,id:"leaf",queryId:4});
 nested.edges.push({...nested.edges[0]!,id:"leaf",from:"detail",to:"leaf"});
 assert.throws(()=>parseHierarchyGraph(nested),/HIERARCHY_MASTER_PANELS_INVALID/);
});
test("master selection never returns partial panes when sibling access is revoked or parent witness changes",async()=>{
 for(const failure of ["denied","witness","foreign"]){
  const f=masterFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
  if(failure==="denied")f.state.denied=3;
  if(failure==="witness")f.state.rootWitness="4:"+"a".repeat(64);
  await assert.rejects(f.service.master(1,r.contextId,failure==="foreign"?"b":"a",f.identity,r.rowRefs[0],f.meta));
  if(failure==="denied")assert(!f.state.pages.some(p=>p.queryId===3));
  if(failure!=="foreign")await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta),failure==="witness"?/HIERARCHY_SOURCE_PAGE_CHANGED/:/CONTEXT_NOT_FOUND/);
 }
});

test("master panel paging keeps sibling positions, exact source witnesses and server-owned row bindings",async()=>{
 const f=masterFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const row=r.rowRefs[0];
 await f.service.master(1,r.contextId,"a",f.identity,row,f.meta);
 const p2=await f.service.master(1,r.contextId,"a",f.identity,row,f.meta,{panelId:"treatments",page:2});
 assert.deepEqual(p2.panels.map(p=>p.pagination.page),[1,2]);
 const p3=await f.service.master(1,r.contextId,"a",f.identity,row,f.meta,{panelId:"open",page:3});
 assert.deepEqual(p3.panels.map(p=>p.pagination.page),[3,2]);
 assert(f.state.pages.filter(p=>p.queryId!==1).every(p=>p.values.KEY===11));
 assert.equal(f.state.successes,7);
 assert.deepEqual((f.state.pages.filter(p=>p.queryId!==1).at(-1)!.plan as any).expectedWitness,f.state.childWitness);
 const reset=await f.service.master(1,r.contextId,"a",f.identity,row,f.meta);
 assert.deepEqual(reset.panels.map(p=>p.pagination.page),[1,1]);
});
test("master paging refuses unknown/stale selection, sibling authorization drift and changed source",async()=>{
 for(const failure of ["before-selection","unknown-panel","sibling-denied","source-changed","parent-page"]){
  const f=masterFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);let row=r.rowRefs[0];
  if(failure!=="before-selection")await f.service.master(1,r.contextId,"a",f.identity,row,f.meta);
  if(failure==="sibling-denied")f.state.denied=3;
  if(failure==="source-changed")f.state.childWitness="4:"+"a".repeat(64);
  if(failure==="parent-page"){const next:any=await f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:2})},f.meta);row=next.rowRefs[0];}
  await assert.rejects(f.service.master(1,r.contextId,"a",f.identity,row,f.meta,{panelId:failure==="unknown-panel"?"fake":"open",page:2}));
  await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta),failure==="source-changed"?/HIERARCHY_SOURCE_PAGE_CHANGED/:/CONTEXT_NOT_FOUND/);
 }
});
test("PIN master paging uses current device page policy and rejects revoked panel",async()=>{
 const f=masterFixture();f.state.pin=true;f.state.pinApproved=true;f.state.managerApproved=true;f.state.pinPagePolicy={mode:"FIXED",pageSize:10};
 const r:any=await f.pinService.create(1,"owner",{},f.identity,f.meta);
 const first=await f.pinService.master(1,r.contextId,"owner",f.identity,r.rowRefs[0],f.meta);
 assert(first.panels.every(p=>p.pagination.pageSize===10));
 f.state.pinDenied=3;
 await assert.rejects(f.pinService.master(1,r.contextId,"owner",f.identity,r.rowRefs[0],f.meta,{panelId:"open",page:1}));
});

test("configured sort directions travel with each level, including back; old graph remains compatible",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;f.state.graph.nodes[0]!.orderBy=["ID","NAME"];f.state.graph.nodes[0]!.orderDirections=["DESC","ASC"];f.state.graph.nodes[1]!.orderDirections=["DESC"];
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 await f.service.act(1,child.contextId,"a",f.identity,{kind:"BACK"},f.meta);
 assert.deepEqual(f.state.pages.map(p=>(p.plan as any).orderDirections),[["DESC","ASC"],["DESC"],["DESC","ASC"]]);
 const old=graph();assert.equal(parseHierarchyGraph(old).nodes[0]!.orderDirections,undefined);
 old.nodes[0]!.orderDirections=["ASC","DESC"];assert.throws(()=>parseHierarchyGraph(old));
});

test("explicit hidden mapping and sorting stay server-only; unapproved use and hidden click triggers are refused",async()=>{
 const f=hierarchyFixture();f.state.managerApproved=true;f.state.hidden=true;
 const g=f.state.graph;g.nodes[0]!.hiddenMappingKeys=["ID"];g.nodes[0]!.hiddenSortKeys=["ID"];g.nodes[1]!.hiddenSortKeys=["ID"];
 await f.service.validate(1,g,f.identity);
 const options=await f.service.options(1,f.identity);assert.equal(options.columns.find(c=>c.name==="ID")?.isVisible,false);
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 assert.equal(root.result.columns.some((c:any)=>c.name==="ID"),false);assert.equal(Object.hasOwn(root.result.rows[0],"ID"),false);assert.equal(root.columns.some((c:any)=>c.name==="ID"),false);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(f.state.pages.at(-1)!.values.KEY,11);assert.equal(Object.hasOwn(child.result.rows[0],"ID"),false);
 const missing=structuredClone(g);missing.nodes[0]!.hiddenMappingKeys=[];await assert.rejects(f.service.validate(1,missing,f.identity),/HIERARCHY_MASKED_OR_HIDDEN_KEY/);
 const trigger=structuredClone(g);trigger.edges[0]!.trigger="COLUMN";trigger.edges[0]!.column="ID";await assert.rejects(f.service.validate(1,trigger,f.identity),/HIERARCHY_MASKED_OR_HIDDEN_KEY/);
 const masked=hierarchyFixture();masked.state.hidden=true;masked.state.masked=true;await assert.rejects(masked.service.validate(1,g,masked.identity),/HIERARCHY_MASKED_OR_HIDDEN_KEY/);
});

test("small leaf mode requests a bounded page, keeps larger results pageable and honors fixed PIN sizing",async()=>{
 const f=hierarchyFixture();f.state.graph.nodes[1]!.singlePageMode=true;
 const root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 assert.equal(child.singlePageMode,true);assert.equal(child.pagination.pageSize,100);assert.equal(child.pageSizeFixed,true);
 const g=graph();g.nodes[0]!.singlePageMode=true;assert.throws(()=>parseHierarchyGraph(g));
 const p=hierarchyFixture();p.state.graph.nodes[1]!.singlePageMode=true;p.state.pin=true;p.state.managerApproved=true;p.state.pinApproved=true;p.state.pinPagePolicy={mode:"FIXED",pageSize:2};
 const pr:any=await p.pinService.create(1,"a",{},p.identity,p.meta);
 const pc:any=await p.pinService.act(1,pr.contextId,"a",p.identity,{kind:"NAVIGATE",edge:"open",rowRef:pr.rowRefs[0]},p.meta);
 assert.equal(pc.singlePageMode,true);assert.equal(pc.pagination.pageSize,2);assert.equal(pc.pagination.totalPages,2);
});

test("source-only page drift clears old handles; explicit refresh preserves the current level",async()=>{
 const f=hierarchyFixture(),root:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const child:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
 f.state.childWitness="4:"+"d".repeat(64);
 await assert.rejects(f.service.act(1,root.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({page:2})},f.meta),/HIERARCHY_SOURCE_PAGE_CHANGED/);
 await assert.rejects(f.service.act(1,root.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:child.rowRefs[0]},f.meta),/HIERARCHY_SOURCE_PAGE_CHANGED/);
 const fresh:any=await f.service.act(1,root.contextId,"a",f.identity,{kind:"REFRESH"},f.meta);
 assert.equal(fresh.depth,2);assert.equal(fresh.pagination.page,1);assert.notEqual(fresh.rowRefs[0],child.rowRefs[0]);
 assert.equal(f.state.pages.at(-1)!.values.KEY,11);
});
test("a changed middle ancestor falls back to level two, not the root",async()=>{
 const f=hierarchyFixture();const g=f.state.graph;
 g.nodes.push({...g.nodes[1]!,id:"leaf",queryId:3});g.edges.push({...g.edges[0]!,id:"leafOpen",from:"detail",to:"leaf"});
 const r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 const m:any=await f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:r.rowRefs[0]},f.meta);
 await f.service.act(1,r.contextId,"a",f.identity,{kind:"NAVIGATE",edge:"leafOpen",rowRef:m.rowRefs[0]},f.meta);
 f.state.childWitness="4:"+"d".repeat(64);
 const before=f.state.pages.filter(p=>p.queryId===3).length;
 const fresh:any=await f.service.act(1,r.contextId,"a",f.identity,{kind:"REFRESH"},f.meta);
 assert.equal(fresh.depth,2);assert.equal(fresh.recoveredAncestor,true);assert.equal(f.state.pages.filter(p=>p.queryId===3).length,before);
});
test("authorization revocation during recovery never resumes delivery",async()=>{
 const f=hierarchyFixture(),r:any=await f.service.create(1,"a",{},f.identity,f.meta);
 f.state.rootWitness="4:"+"e".repeat(64);
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"PAGE",controls:hierarchyPageSchema.parse({})},f.meta),/HIERARCHY_SOURCE_PAGE_CHANGED/);
 f.state.denied=1;await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"REFRESH"},f.meta));
 assert.equal(f.state.successes,1);f.state.denied=0;
 await assert.rejects(f.service.act(1,r.contextId,"a",f.identity,{kind:"REFRESH"},f.meta),/CONTEXT_NOT_FOUND/);
});

test("TEST_H01-style hidden NUMBER AMOUNT survives explicit compound sort and mapping in JWT and PIN",async()=>{
 for(const mode of ["JWT","PIN"] as const){
  const f=hierarchyFixture();f.state.amountScenario=true;f.state.managerApproved=true;f.state.pinApproved=true;
  const g=f.state.graph;g.nodes[0]!.orderBy=["SDATE","AMOUNT"];g.nodes[0]!.orderDirections=["DESC","DESC"];
  g.nodes[0]!.hiddenSortKeys=["AMOUNT"];g.nodes[0]!.hiddenMappingKeys=["AMOUNT"];
  g.edges[0]!.bindings=[{field:"AMOUNT",parameter:"KEY",type:"NUMBER"}];
  const options=await f.service.options(1,f.designIdentity);
  assert.deepEqual(options.columns.find(c=>c.name==="AMOUNT"),{name:"AMOUNT",label:"金額",isVisible:false,canBind:true});
  await f.service.validate(1,g,f.designIdentity);
  for(const key of ["hiddenSortKeys","hiddenMappingKeys"] as const){
   const invalid=structuredClone(g);invalid.nodes[0]![key]=[];
   await assert.rejects(f.service.validate(1,invalid,f.designIdentity),/HIERARCHY_MASKED_OR_HIDDEN_KEY/);
  }
  // The real repository parses persisted GraphJson into schema order on every read.
  f.state.graph=parseHierarchyGraph(g);
  f.state.pin=mode==="PIN";const service=mode==="PIN"?f.pinService:f.service;
  const root=await service.create(1,"test-owner",{},f.identity,f.meta);
  assert(!root.result.columns.some(c=>c.name==="AMOUNT"));assert(!root.columns.some(c=>c.name==="AMOUNT"));
  assert(!Object.hasOwn(root.result.rows[0]!,"AMOUNT"));
  assert.deepEqual((f.state.pages[0]!.plan as any).orderBy,["SDATE","AMOUNT"]);
  assert.deepEqual((f.state.pages[0]!.plan as any).orderDirections,["DESC","DESC"]);
  const child=await service.act(1,root.contextId,"test-owner",f.identity,{kind:"NAVIGATE",edge:"open",rowRef:root.rowRefs[0]},f.meta);
  assert("depth" in child);assert.equal(child.depth,2);assert.equal(f.state.pages[1]!.values.KEY,102);
  assert.equal(f.state.successes,2);
 }
});
