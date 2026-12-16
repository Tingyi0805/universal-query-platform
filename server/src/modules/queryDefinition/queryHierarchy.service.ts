import {createHash,randomBytes} from "node:crypto";
import type sql from "mssql";
import {devicePagePolicySchema,effectivePageSize,inheritPagePolicy,type DevicePagePolicy} from "../auth/workstationPagePolicy.js";
import {deliveryReportColumns,QueryDeliveryError,createQueryDelivery} from "./queryDelivery.js";
import {createManagerApprovedQueryDelivery,defaultManagerApprovedQueryDependencies} from "./queryManagerApprovedDelivery.js";
import {listDatasetParameters} from "../dataset/parameter.repository.js";
import {runtimeParameterDefinitions} from "../dataset/parameterSync.js";
import {typedDrillValue} from "../dashboard/dashboardDrilldown.schema.js";
import {startAudit,completeAuditFailure} from "../audit/audit.repository.js";
import {finalizeDeliveryAudit} from "../audit/deliveryAudit.repository.js";
import {parseHierarchyGraph,hierarchyPageSchema,type HierarchyGraph,type HierarchyPage} from "./queryHierarchy.contract.js";
import {queryHierarchyRepository,readHierarchyQueryRevision,type HierarchyIdentity} from "./queryHierarchy.repository.js";
import {createHierarchyApprovalDelivery,createHierarchyPageDelivery,createHierarchyMetadataDelivery,type HierarchyOpen} from "./queryHierarchy.page.js";
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const opaque=()=>randomBytes(32).toString("base64url");
export const hierarchyServiceDependencies={delivery:createHierarchyApprovalDelivery(),transactionDelivery:createHierarchyMetadataDelivery,parameters:listDatasetParameters,revision:readHierarchyQueryRevision,
 store:queryHierarchyRepository,page:createHierarchyPageDelivery(),startAudit,finalizeDeliveryAudit,completeAuditFailure,now:Date.now};
type Frame={node:string;values:Record<string,unknown>;controls:HierarchyPage;witness?:{controls:string;source:string}};
type MasterPageState={page:number;witness:NonNullable<Frame["witness"]>;evidence:string};
type Context={root:number;owner:string;savedRevision:string;graph:HierarchyGraph;expires:number;stack:Frame[];rows:Map<string,Record<string,unknown>>;
 bindings:Record<string,string>;evidence:Map<string,string>;busy:boolean;bytes:number;pagePolicy:DevicePagePolicy;recoveryRequired?:boolean;masterSelection?:{rowRef:string;panels:Map<string,MasterPageState>}};
type Meta={ipAddress:string|null;userAgent:string|null};
// Only verified source drift is recoverable. Authorization, audit, invalid
// references, configuration drift and expiry still invalidate the context.
class SourcePageChanged extends QueryDeliveryError{
 constructor(readonly ancestorDepth?:number){super("HIERARCHY_SOURCE_PAGE_CHANGED",409);}
}
const isSourceDrift=(error:unknown)=>error instanceof Error&&error.message==="HIERARCHY_SOURCE_PAGE_CHANGED";

// Prefer one bounded page for small leaf results. A fixed workstation policy
// still wins, and larger results remain pageable rather than being discarded.
function layerPageSize(policy:DevicePagePolicy,node:HierarchyGraph["nodes"][number],requested?:number){
 return node.singlePageMode&&policy.mode!=="FIXED"?100:effectivePageSize(policy,node.pageSize,requested);
}
function approvedReportKeys(c:HierarchyOpen){
 return ("receipt" in c?c.reports:deliveryReportColumns(c.snapshot.policy,c.reports)).map(r=>({...r,canFilter:"receipt" in c?c.receipt.approval.columns.includes(r.columnName):c.snapshot.policy.rules.some(p=>p.columnName===r.columnName&&p.mode==="NONE")}));
}
export function hierarchyVisibleColumns(c:HierarchyOpen){
 const reports=approvedReportKeys(c).filter(r=>r.isVisible).sort((a,b)=>a.displayOrder-b.displayOrder);
 if(!reports.length||reports.some(r=>r.groupOrder!==null||r.aggregateType!=="NONE"))throw new QueryDeliveryError("HIERARCHY_REPORT_REQUIRES_FLAT_COLUMNS");
 // Keep legacy structural binding JSON property order for saved graphs.
 return reports.map(({canFilter,...r},i)=>({...r,key:`c${i}`,canFilter}));
}
function eligibleHiddenKeys(c:HierarchyOpen){
 return approvedReportKeys(c).filter(r=>!r.isVisible&&r.canFilter&&r.groupOrder===null&&r.aggregateType==="NONE");
}
export function createQueryHierarchyService(deps=hierarchyServiceDependencies,mode:"JWT"|"PIN"="JWT"){
 const contextLifetime=(actor:Awaited<ReturnType<HierarchyIdentity>>)=>mode==="PIN"?1000*(Number.isInteger(actor.pinIdleSeconds)&&actor.pinIdleSeconds!>=60&&actor.pinIdleSeconds!<=900?actor.pinIdleSeconds!:180):120000;
 const policyFor=(actor:Awaited<ReturnType<HierarchyIdentity>>)=>devicePagePolicySchema.parse(mode==="PIN"?actor.pinPagePolicy??inheritPagePolicy:inheritPagePolicy);
 const contexts=new Map<string,Context>();const sweep=()=>{for(const [id,c] of contexts)if(c.expires<=deps.now())contexts.delete(id);};
 const timer=setInterval(sweep,10000);timer.unref();
 function refuse(id:string,c:Context,error:unknown){
  if(error instanceof SourcePageChanged&&contexts.get(id)===c&&c.stack.length&&c.expires>deps.now()){
   // Keep only server-owned navigation parameters, never old row references or panes.
   c.rows.clear();c.masterSelection=undefined;c.recoveryRequired=true;
   c.bytes=Buffer.byteLength(JSON.stringify(c.stack));
  }else contexts.delete(id);
 }
 const requireIdentity=async(identity:HierarchyIdentity,tx?:sql.Transaction)=>{const a=await identity(tx);if(Boolean(a.pinSession)!==(mode==="PIN"))throw new QueryDeliveryError("PIN_HIERARCHY_NOT_VERIFIED",403);return a;};
 async function inspect(node:HierarchyGraph["nodes"][number],graph:HierarchyGraph,identity:HierarchyIdentity,tx?:sql.Transaction){
  await requireIdentity(identity,tx);
  const c=await (tx?deps.transactionDelivery(tx):deps.delivery).open(node.queryId,"EXECUTE",(t)=>requireIdentity(identity,t??tx));await c.revalidate(tx);
  const columns=hierarchyVisibleColumns(c),clear=new Set(columns.filter(r=>r.canFilter).map(r=>r.columnName));
  // Report visibility is not a disclosure policy. Hidden keys must be explicitly
  // configured for one server-only purpose, and still pass the live raw policy.
  const hidden=new Set(eligibleHiddenKeys(c).map(r=>r.columnName)),mapping=node.hiddenMappingKeys??[],sorting=node.hiddenSortKeys??[];
  if([...mapping,...sorting].some(k=>!hidden.has(k)))throw new QueryDeliveryError("HIERARCHY_MASKED_OR_HIDDEN_KEY",403);
  for(const field of node.orderBy)if(!clear.has(field)&&!sorting.includes(field))throw new QueryDeliveryError("HIERARCHY_MASKED_OR_HIDDEN_KEY",403);
  for(const edge of graph.edges.filter(e=>e.from===node.id)){
   if(edge.column&&!clear.has(edge.column))throw new QueryDeliveryError("HIERARCHY_MASKED_OR_HIDDEN_KEY",403);
   for(const b of edge.bindings)if(!clear.has(b.field)&&!mapping.includes(b.field))throw new QueryDeliveryError("HIERARCHY_MASKED_OR_HIDDEN_KEY",403);
  }
  const parameters=runtimeParameterDefinitions(c.dataset.sqlText,await deps.parameters(c.query.datasetId,tx));
  const revision=await deps.revision(node.queryId,tx);
  const exactBinding=hash([node.queryId,c.query.datasetId,revision,parameters,"receipt" in c?c.receipt:c.snapshot,c.reports]);
  // A saved graph describes the structural contract, not a particular approval
  // receipt. Fresh opens still require live authorization and current approval.
  // Source revision, exact SQL, parameter/column contracts and protection mode
  // remain bound. In-flight contexts always bind the exact live evidence.
  const sourceRevision=revision.slice(revision.lastIndexOf(":")+1);
  const protection="receipt" in c?["manager",c.receipt.approval.columns,c.receipt.pinReadOnlyApproved===true]:["policy",c.snapshot.policy.rules];
  const binding=hash(["HIERARCHY_STRUCTURAL_BINDING_V1",node.queryId,c.query.datasetId,c.dataset.dataSourceId,sourceRevision,c.dataset.sqlText,parameters,c.reports,columns,protection]);
  return {c,columns,parameters,binding,exactBinding,evidence:hash([c.fingerprint,revision,parameters,exactBinding])};
 }
 function matchesBinding(saved:string|undefined,state:Awaited<ReturnType<typeof inspect>>){return saved===state.binding||saved===state.exactBinding;}
 async function inspectGraph(root:number,input:unknown,identity:HierarchyIdentity,tx?:sql.Transaction){
  const graph=parseHierarchyGraph(input);if(graph.nodes.find(n=>n.id===graph.root)!.queryId!==root)throw new QueryDeliveryError("HIERARCHY_ROOT_MISMATCH",400);
  const states=new Map<string,Awaited<ReturnType<typeof inspect>>>();
  for(const n of graph.nodes)states.set(n.id,await inspect(n,graph,identity,tx));
  for(const e of graph.edges){const definitions=states.get(e.to)!.parameters;
   if(definitions.some(p=>!e.bindings.some(b=>b.parameter===p.name))||e.bindings.some(b=>!definitions.some(p=>p.name===b.parameter&&p.dataType===b.type&&p.controlType!=="MULTISELECT")))
    throw new QueryDeliveryError("HIERARCHY_PARAMETER_MAPPING_INVALID",400);
  }
  return {graph,states};
 }
 async function validate(root:number,input:unknown,identity:HierarchyIdentity,tx?:sql.Transaction){if(mode==="PIN")throw new QueryDeliveryError("FORBIDDEN",403);return (await inspectGraph(root,input,identity,tx)).graph;}
 async function bindingEvidence(root:number,input:unknown,identity:HierarchyIdentity,tx?:sql.Transaction){if(mode==="PIN")throw new QueryDeliveryError("FORBIDDEN",403);const x=await inspectGraph(root,input,identity,tx);return Object.fromEntries([...x.states].map(([id,state])=>[id,state.binding]));}
 async function check(id:string,c:Context,identity:HierarchyIdentity,tx?:sql.Transaction){
  sweep();if(contexts.get(id)!==c||c.expires<=deps.now())throw new QueryDeliveryError("HIERARCHY_CONTEXT_EXPIRED",410);
  const actor=await requireIdentity(identity,tx);
  if(JSON.stringify(policyFor(actor))!==JSON.stringify(c.pagePolicy))throw new QueryDeliveryError("PIN_SESSION_INVALID",401);
  const saved=await deps.store.read(c.root);
  if(!saved||saved.revision!==c.savedRevision||hash(saved.graph)!==hash(c.graph))throw new QueryDeliveryError("HIERARCHY_CONFIGURATION_CHANGED");
  const states=new Map<string,Awaited<ReturnType<typeof inspect>>>();
  for(const f of c.stack){const n=c.graph.nodes.find(n=>n.id===f.node)!;const state=await inspect(n,c.graph,identity,tx);
   if(!matchesBinding(c.bindings[n.id],state)||c.evidence.get(n.id)!==state.evidence)throw new QueryDeliveryError("HIERARCHY_AUTHORIZATION_CHANGED",403);states.set(n.id,state);}
  return states;
 }
 async function deliver(id:string,c:Context,stack:Frame[],identity:HierarchyIdentity,meta:Meta,refresh=false,verifyAncestors=false){
  let audit:number|null=null;const started=deps.now();
  try{
   const checked=await check(id,c,identity);let frame=stack.at(-1)!;const node=c.graph.nodes.find(n=>n.id===frame.node)!;
   const state=checked.get(node.id)??await inspect(node,c.graph,identity);
   if(!matchesBinding(c.bindings[node.id],state)||c.evidence.has(node.id)&&c.evidence.get(node.id)!==state.evidence)throw new QueryDeliveryError("HIERARCHY_AUTHORIZATION_CHANGED",403);
   if(stack.length>1){const edge=c.graph.edges.find(e=>e.from===stack.at(-2)!.node&&e.to===node.id);
    if(!edge||state.parameters.some(p=>!Object.hasOwn(frame.values,p.name))||Object.keys(frame.values).some(k=>!state.parameters.some(p=>p.name===k)))throw new QueryDeliveryError("HIERARCHY_PARAMETER_MAPPING_INVALID",400);}
   c.evidence.set(node.id,state.evidence);
   const select=(key:string)=>{const column=state.columns.find(r=>r.key===key&&r.canFilter);if(!column)throw new QueryDeliveryError("HIERARCHY_COLUMN_KEY_INVALID",400);return column.columnName;};
   const search=frame.controls.search?{column:select(frame.controls.search.column),text:frame.controls.search.text}:null;
   const sort=frame.controls.sort?{column:select(frame.controls.sort.column),direction:frame.controls.sort.direction}:null;
   audit=await deps.startAudit({eventType:"QUERY_EXECUTE",userId:state.c.actor.userId,queryDefinitionId:state.c.query.id,datasetId:state.c.query.datasetId,parameters:null,...meta});
   if(!audit||!Number.isSafeInteger(audit)||audit<=0)throw new QueryDeliveryError("QUERY_AUDIT_REQUIRED",503);
   // A refresh establishes a new witness only for the current layer. Verify
   // every ancestor against its old witness before reusing any bound values.
   // Never deliver ancestor rows or navigate using newly substituted keys.
   if(refresh||verifyAncestors){
    for(const [index,parent] of stack.slice(0,-1).entries()){
     const ancestor=checked.get(parent.node),ancestorNode=c.graph.nodes.find(n=>n.id===parent.node);
     if(!ancestor||!ancestorNode||!parent.witness)throw new QueryDeliveryError("HIERARCHY_AUTHORIZATION_CHANGED",403);
     const selectAncestor=(key:string)=>{const col=ancestor.columns.find(x=>x.key===key&&x.canFilter);if(!col)throw new QueryDeliveryError("HIERARCHY_COLUMN_KEY_INVALID",400);return col.columnName;};
     const ancestorSearch=parent.controls.search?{column:selectAncestor(parent.controls.search.column),text:parent.controls.search.text}:null;
     const ancestorSort=parent.controls.sort?{column:selectAncestor(parent.controls.sort.column),direction:parent.controls.sort.direction}:null;
     if(parent.witness.controls!==hash([ancestorSearch,ancestorSort]))throw new QueryDeliveryError("HIERARCHY_AUTHORIZATION_CHANGED",403);
     try{
      const verified=await deps.page(ancestor.c,parent.values,{...parent.controls,pageSize:layerPageSize(c.pagePolicy,ancestorNode,parent.controls.pageSize),orderBy:ancestorNode.orderBy,orderDirections:ancestorNode.orderDirections,search:ancestorSearch,sort:ancestorSort,expectedWitness:parent.witness.source});
      if(verified.sourceWitness!==parent.witness.source)throw new SourcePageChanged(index+1);
     }catch(error){if(isSourceDrift(error)||error instanceof Error&&error.message==="HIERARCHY_PAGE_OUT_OF_RANGE")throw new SourcePageChanged(index+1);throw error;}
    }
   }
   const controlKey=hash([search,sort]),expectedWitness=!refresh&&frame.witness?.controls===controlKey?frame.witness.source:undefined;
   const pageSize=layerPageSize(c.pagePolicy,node,frame.controls.pageSize);
   const fetchPage=()=>deps.page(state.c,frame.values,{...frame.controls,pageSize,orderBy:node.orderBy,orderDirections:node.orderDirections,search,sort,expectedWitness});
   let output:Awaited<ReturnType<typeof deps.page>>;
   try{output=await fetchPage();}catch(error){
    if(expectedWitness&&(isSourceDrift(error)||error instanceof Error&&error.message==="HIERARCHY_PAGE_OUT_OF_RANGE"))throw new SourcePageChanged();
    if(!refresh||frame.controls.page===1||!(error instanceof Error)||error.message!=="HIERARCHY_PAGE_OUT_OF_RANGE")throw error;
    frame={...frame,controls:{...frame.controls,page:1}};stack=stack.map((f,i)=>i===stack.length-1?frame:f);
    output=await fetchPage();
   }
   if(output.pagination.pageSize!==pageSize)throw new QueryDeliveryError("HIERARCHY_PAGE_SIZE_MISMATCH",503);
   if(typeof output.sourceWitness!=="string"||!/^(0|[1-9][0-9]*):[a-f0-9]{64}$/.test(output.sourceWitness))throw new QueryDeliveryError("HIERARCHY_PAGING_WITNESS_REQUIRED",503);
   if(expectedWitness&&expectedWitness!==output.sourceWitness)throw new SourcePageChanged();
   stack=stack.map((f,i)=>i===stack.length-1?{...f,witness:{controls:controlKey,source:output.sourceWitness!}}:f);
   const visible=new Set(state.columns.map(r=>r.columnName));
   const result={...output.result,columns:output.result.columns.filter(col=>visible.has(col.name)),rows:output.result.rows.map(row=>Object.fromEntries(Object.entries(row).filter(([k])=>visible.has(k))))};
   const refs=new Map<string,Record<string,unknown>>(),fields=new Set(c.graph.edges.filter(e=>e.from===node.id).flatMap(e=>e.bindings.map(b=>b.field)));
   const rowRefs=output.result.rows.map(row=>{const ref=opaque(),values:Record<string,unknown>=Object.create(null);for(const f of fields){if(!Object.hasOwn(row,f))throw new QueryDeliveryError("HIERARCHY_FIELD_MISSING");values[f]=row[f];}refs.set(ref,values);return ref;});
   const bytes=Buffer.byteLength(JSON.stringify([stack,[...refs]]));
   if(bytes>2000000||[...contexts.values()].reduce((n,v)=>n+v.bytes,bytes)>20000000)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
   const final=async(tx?:sql.Transaction)=>{
    const current=await check(id,c,identity,tx);const now=current.get(node.id)??await inspect(node,c.graph,identity,tx);
    if(!matchesBinding(c.bindings[node.id],now)||now.evidence!==state.evidence)throw new QueryDeliveryError("HIERARCHY_AUTHORIZATION_CHANGED",403);
    await state.c.revalidate(tx);
   };
   await deps.finalizeDeliveryAudit(audit,{rowCount:result.rows.length,durationMs:deps.now()-started},final);await final();
   c.stack=stack;c.rows=refs;c.bytes=bytes;c.masterSelection=undefined;c.recoveryRequired=false;
   return {contextId:id,expiresAtUtc:new Date(c.expires).toISOString(),depth:stack.length,trail:stack.map(f=>f.node===node.id?state.c.query.name:checked.get(f.node)!.c.query.name),
    controls:frame.controls,pageSizeFixed:c.pagePolicy.mode==="FIXED"||node.singlePageMode===true,...(node.singlePageMode?{singlePageMode:true}:{}),query:{name:state.c.query.name,code:state.c.query.code},layout:node.layout,masterWidth:node.masterWidth,result,pagination:output.pagination,columns:state.columns.map(r=>({key:r.key,name:r.columnName,label:r.displayLabel,canFilter:r.canFilter,alignment:r.alignment})),rowRefs,
    actions:c.graph.edges.filter(e=>e.from===node.id).map(e=>({id:e.id,label:e.label,trigger:e.trigger,display:e.display,panelHeight:e.panelHeight,columnKey:e.column?state.columns.find(r=>r.columnName===e.column)!.key:null})),disclosureId:output.disclosureId};
  }catch(e){refuse(id,c,e);if(audit)await deps.completeAuditFailure(audit,{errorCode:"HIERARCHY_DELIVERY_REJECTED"}).catch(()=>undefined);throw e;}
 }
 // This operation never mutates the parent's active stack or exposes child row
 // handles. Temporary server-owned contexts reuse the ordinary delivery and
 // audit pipeline; no response is returned until every panel passes.
 async function master(root:number,id:string,owner:string,identity:HierarchyIdentity,rowRef:string,meta:Meta,change?:{panelId:string;page:number}){
  sweep();const c=contexts.get(id);if(!c||c.root!==root||c.owner!==owner)throw new QueryDeliveryError("HIERARCHY_CONTEXT_NOT_FOUND",404);
  const actor=await requireIdentity(identity);
  if(c.busy)throw new QueryDeliveryError("HIERARCHY_CONTEXT_BUSY");if(c.recoveryRequired)throw new SourcePageChanged();c.busy=true;
  const temporary:{id:string;context:Context}[]=[];
  try{
   await check(id,c,identity);
   if(mode==="PIN")c.expires=deps.now()+contextLifetime(actor);
   const parent=c.stack.at(-1),node=c.graph.nodes.find(n=>n.id===parent?.node),row=c.rows.get(rowRef);
   if(!parent||node?.layout!=="MASTER_DETAIL"||!row)throw new QueryDeliveryError("HIERARCHY_ROW_REFERENCE_INVALID",403);
   const edges=c.graph.edges.filter(e=>e.from===node.id);
   if(!edges.length||edges.length>4)throw new QueryDeliveryError("HIERARCHY_MASTER_PANELS_INVALID",400);
   if(contexts.size+edges.length>100)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
   const previous=change?c.masterSelection:undefined;
   if(change&&(!previous||previous.rowRef!==rowRef||!previous.panels.has(change.panelId)||
     !Number.isSafeInteger(change.page)||change.page<1||change.page>1000000))
    throw new QueryDeliveryError("HIERARCHY_MASTER_PAGE_INVALID",400);
   const panels=[],nextPages=new Map<string,MasterPageState>();
   for(const edge of edges){
    await check(id,c,identity);
    const values:Record<string,unknown>=Object.create(null);
    for(const b of edge.bindings){
     const v=typedDrillValue(row[b.field],b.type);
     if(typeof v==="number"&&!Number.isSafeInteger(v))throw new QueryDeliveryError("HIERARCHY_BINDING_PRECISION",400);
     values[b.parameter]=v;
    }
    const childId=opaque(),child:Context={...c,stack:c.stack.map(f=>({...f})),rows:new Map(),evidence:new Map(c.evidence),bytes:0,busy:true};
    if(contexts.size>=100)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
    contexts.set(childId,child);temporary.push({id:childId,context:child});
    const saved=previous?.panels.get(edge.id);
    if(previous&&!saved)throw new QueryDeliveryError("HIERARCHY_MASTER_PAGE_INVALID",400);
    if(saved)child.evidence.set(edge.to,saved.evidence);
    const page=change?.panelId===edge.id?change.page:saved?.page??1;
    const view=await deliver(childId,child,[...child.stack,{node:edge.to,values,controls:hierarchyPageSchema.parse({page}),witness:saved?.witness}],identity,meta,false,true);
    const witness=child.stack.at(-1)?.witness,evidence=child.evidence.get(edge.to);
    if(!witness||!evidence||view.pagination.page!==page)throw new QueryDeliveryError("HIERARCHY_MASTER_PAGE_INVALID",503);
    nextPages.set(edge.id,{page,witness,evidence});
    panels.push({id:edge.id,label:edge.label,query:view.query,layout:view.layout,result:view.result,columns:view.columns,pagination:view.pagination,...(view.singlePageMode?{singlePageMode:true}:{})});
    if(Buffer.byteLength(JSON.stringify(panels))>2000000)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
   }
   // A later panel failure, cancellation or authorization drift invalidates the
   // whole selection, not only its failing panel. Never return partial data.
   for(const item of temporary)await check(item.id,item.context,identity);
   await check(id,c,identity);
   c.masterSelection={rowRef,panels:nextPages};
   return {contextId:id,expiresAtUtc:new Date(c.expires).toISOString(),rowRef,panels};
  }catch(e){refuse(id,c,e);throw e;}finally{
   for(const item of temporary)contexts.delete(item.id);
   c.busy=false;
  }
 }
 return {validate,bindingEvidence,master,async options(queryId:number,identity:HierarchyIdentity){
  const c=await deps.delivery.open(queryId,"EXECUTE",()=>requireIdentity(identity));const columns=hierarchyVisibleColumns(c);
  const parameters=runtimeParameterDefinitions(c.dataset.sqlText,await deps.parameters(c.query.datasetId));await c.revalidate();
  return {columns:[...columns.map(r=>({name:r.columnName,label:r.displayLabel,canBind:r.canFilter,isVisible:true})),...eligibleHiddenKeys(c).map(r=>({name:r.columnName,label:r.displayLabel,canBind:true,isVisible:false}))],parameters:parameters.map(p=>({name:p.name,dataType:p.dataType,controlType:p.controlType}))};
 },async create(root:number,owner:string,values:Record<string,unknown>,identity:HierarchyIdentity,meta:Meta){
  sweep();const actor=await requireIdentity(identity);if(contexts.size>=100)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
  const saved=await deps.store.read(root);if(!saved)throw new QueryDeliveryError("HIERARCHY_NOT_CONFIGURED",404);
  const g=parseHierarchyGraph(saved.graph);if(g.nodes.find(n=>n.id===g.root)!.queryId!==root)throw new QueryDeliveryError("HIERARCHY_ROOT_MISMATCH",400);
  const state=await inspect(g.nodes.find(n=>n.id===g.root)!,g,identity);
  if(!matchesBinding(saved.bindings[g.root],state))throw new QueryDeliveryError("HIERARCHY_SAVED_BINDING_STALE");
  if(Object.keys(values).some(k=>!state.parameters.some(p=>p.name===k)))throw new QueryDeliveryError("HIERARCHY_PARAMETERS_INVALID",400);
  if(contexts.size>=100)throw new QueryDeliveryError("HIERARCHY_CAPACITY",503);
  const id=opaque(),c:Context={root,owner,savedRevision:saved.revision,graph:g,expires:deps.now()+contextLifetime(actor),stack:[],rows:new Map(),bindings:saved.bindings,evidence:new Map([[g.root,state.evidence]]),busy:true,bytes:0,pagePolicy:policyFor(actor)};
  contexts.set(id,c);try{return await deliver(id,c,[{node:g.root,values,controls:hierarchyPageSchema.parse({})}],identity,meta);}finally{c.busy=false;}
 },async act(root:number,id:string,owner:string,identity:HierarchyIdentity,action:{kind:"PAGE"|"NAVIGATE"|"BACK"|"DELETE"|"REFRESH";edge?:string;rowRef?:string;controls?:HierarchyPage},meta:Meta){
  sweep();const c=contexts.get(id);if(!c||c.root!==root||c.owner!==owner)throw new QueryDeliveryError("HIERARCHY_CONTEXT_NOT_FOUND",404);
  const actor=await requireIdentity(identity);
  if(action.kind==="DELETE"){contexts.delete(id);return {status:"OK"};}
  if(c.busy)throw new QueryDeliveryError("HIERARCHY_CONTEXT_BUSY");if(c.recoveryRequired&&action.kind!=="REFRESH")throw new SourcePageChanged();c.busy=true;
  try{await check(id,c,identity);if(mode==="PIN")c.expires=deps.now()+contextLifetime(actor);const stack=c.stack.map(f=>({...f}));
   if(action.kind==="BACK"){if(stack.length<2)throw new QueryDeliveryError("HIERARCHY_NO_PARENT",400);stack.pop();}
   else if(action.kind==="PAGE"){
    const frame=stack.at(-1)!,node=c.graph.nodes.find(n=>n.id===frame.node)!;
    const next=hierarchyPageSchema.parse(action.controls),oldSize=layerPageSize(c.pagePolicy,node,frame.controls.pageSize);
    const requested=c.pagePolicy.mode==="FIXED"?undefined:next.pageSize??frame.controls.pageSize;
    const newSize=layerPageSize(c.pagePolicy,node,requested);
    stack[stack.length-1]={...frame,controls:{...next,page:newSize===oldSize?next.page:1,pageSize:requested}};
   }
   else if(action.kind==="NAVIGATE"){const edge=c.graph.edges.find(e=>e.id===action.edge&&e.from===stack.at(-1)!.node),row=c.rows.get(action.rowRef??"");
    if(!edge||!row)throw new QueryDeliveryError("HIERARCHY_ROW_REFERENCE_INVALID",403);
    const values:Record<string,unknown>=Object.create(null);for(const b of edge.bindings){const v=typedDrillValue(row[b.field],b.type);if(typeof v==="number"&&!Number.isSafeInteger(v))throw new QueryDeliveryError("HIERARCHY_BINDING_PRECISION",400);values[b.parameter]=v;}
    stack.push({node:edge.to,values,controls:hierarchyPageSchema.parse({})});}
   try{return await deliver(id,c,stack,identity,meta,action.kind==="REFRESH");}
   catch(error){
    if(action.kind!=="REFRESH"||!(error instanceof SourcePageChanged)||!error.ancestorDepth||error.ancestorDepth>=stack.length||contexts.get(id)!==c)throw error;
    // The first changed ancestor is the nearest safe layer: never reuse its
    // stale mapped descendant parameters. All earlier ancestors are rechecked.
    const recovered=await deliver(id,c,stack.slice(0,error.ancestorDepth),identity,meta,true);
    return {...recovered,recoveredAncestor:true};
   }
  }catch(e){refuse(id,c,e);throw e;}finally{c.busy=false;}
 }};
}
export const queryHierarchyService=createQueryHierarchyService();
export const pinQueryHierarchyService=createQueryHierarchyService({...hierarchyServiceDependencies,
 delivery:createHierarchyApprovalDelivery(createQueryDelivery(),createManagerApprovedQueryDelivery(defaultManagerApprovedQueryDependencies,true)),
 transactionDelivery:tx=>createHierarchyMetadataDelivery(tx,undefined,undefined,true),
},"PIN");
