import {useEffect,useRef,useState} from "react";
import {apiRequest} from "../api/client";
import {useAuth} from "../auth/AuthContext";
import "./hierarchy.css";
type Node={id:string;queryId:number;layout:"TABLE"|"CARDS"|"DETAIL"|"MASTER_DETAIL";masterWidth?:number;pageSize:number;orderBy:string[];orderDirections?:("ASC"|"DESC")[];hiddenMappingKeys?:string[];hiddenSortKeys?:string[];singlePageMode?:boolean};
type Edge={id:string;from:string;to:string;label:string;trigger:"ROW"|"COLUMN"|"MORE";column?:string;panelHeight?:number;display:"PAGE"|"PANEL"|"MODAL";bindings:{field:string;parameter:string;type:string}[]};
type Graph={version:1;root:string;nodes:Node[];edges:Edge[]};
type Options={columns:{name:string;label:string;canBind:boolean;isVisible?:boolean}[];parameters:{name:string;dataType:string;controlType:string}[]};
const canUseKey=(n:Node,c:Options["columns"][number],purpose:"sort"|"map"|"trigger")=>c.canBind&&(c.isVisible!==false||(purpose==="sort"?n.hiddenSortKeys?.includes(c.name):purpose==="map"?n.hiddenMappingKeys?.includes(c.name):false)===true);
function configurationIssues(graph:Graph,options:Record<number,Options>,nameOf:(id:string)=>string):string[]{
 const issues:string[]=[];
 for(const n of graph.nodes){
  const name=nameOf(n.id),meta=options[n.queryId],out=graph.edges.filter(e=>e.from===n.id);
  if(!meta){issues.push(`${name}：尚未讀取欄位及參數設定。`);continue;}
  const allowed=new Set(meta.columns.filter(c=>canUseKey(n,c,"map")).map(c=>c.name));
  const sortAllowed=new Set(meta.columns.filter(c=>canUseKey(n,c,"sort")).map(c=>c.name));
  const triggerAllowed=new Set(meta.columns.filter(c=>canUseKey(n,c,"trigger")).map(c=>c.name));
  if([...(n.hiddenMappingKeys??[]),...(n.hiddenSortKeys??[])].some(k=>!meta.columns.some(c=>c.name===k&&c.canBind&&c.isVisible===false)))issues.push(`${name}：隱藏欄位授權已變更，請取消不再適用的設定。`);
  if(!n.orderBy.length||n.orderBy.some(k=>!sortAllowed.has(k)))issues.push(`${name}：請選擇有效的伺服器排序鍵。`);
  if(n.singlePageMode&&(n.id===graph.root||out.length||n.layout==="MASTER_DETAIL"))issues.push(`${name}：單頁模式僅適用於末層明細。`);
  if(n.layout==="MASTER_DETAIL"){
   if(!out.length)issues.push(`${name}：主從式連動至少需要一組子查詢。`);
   if(out.length>4)issues.push(`${name}：主從式連動最多四組子查詢。`);
   if(new Set(out.map(e=>e.to)).size!==out.length)issues.push(`${name}：主從式連動的明細不可重複。`);
   for(const e of out)if(graph.edges.some(child=>child.from===e.to)||graph.nodes.find(child=>child.id===e.to)?.layout==="MASTER_DETAIL")issues.push(`${name} → ${nameOf(e.to)}：明細必須為末層，不可再包含主從式連動或子查詢。`);
  }
  for(const e of out){
   const label=`${name} → ${nameOf(e.to)}`,child=graph.nodes.find(x=>x.id===e.to),target=child?options[child.queryId]:undefined;
   if(!e.label.trim())issues.push(`${label}：請輸入操作名稱。`);
   if(e.trigger==="COLUMN"&&(!e.column||!triggerAllowed.has(e.column)))issues.push(`${label}：請選擇有效的觸發欄位。`);
   if(!target){issues.push(`${label}：尚未取得子查詢參數。`);continue;}
   for(const p of target.parameters){
    const matches=e.bindings.filter(b=>b.parameter===p.name);
    if(matches.length!==1||matches[0]!.type!==p.dataType||!allowed.has(matches[0]!.field))issues.push(`${label}：請完成 ${p.name} 的有效參數映射。`);
   }
   if(e.bindings.some(b=>!target.parameters.some(p=>p.name===b.parameter)))issues.push(`${label}：參數定義已異動，請重新載入並確認映射。`);
  }
 }
 return [...new Set(issues)];
}
export function QueryHierarchyEditor({queryId}:{queryId:number}){
 const {accessToken}=useAuth(),[graph,setGraph]=useState<Graph|null>(null),[revision,setRevision]=useState<string|null>(null),[queries,setQueries]=useState<{id:number;name:string}[]>([]);
 const [options,setOptions]=useState<Record<number,Options>>({}),[parent,setParent]=useState("root"),[child,setChild]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const base=`/queries/${queryId}/hierarchy`;
 const [reload,setReload]=useState(0),live=useRef(""),savedGraph=useRef("");const identity=`${queryId}|${accessToken}|${reload}`;live.current=identity;
 useEffect(()=>{const controller=new AbortController();setGraph(null);savedGraph.current="";setRevision(null);setMessage("");setOptions({});
  void Promise.all([apiRequest<{graph:Graph|null;revision:string}>(base+"/configuration",{signal:controller.signal},accessToken),apiRequest<{queries:{id:number;name:string}[]}>("/queries",{signal:controller.signal},accessToken)]).then(async([saved,list])=>{
   if(controller.signal.aborted)return;
   const g=saved.graph??{version:1 as const,root:"root",nodes:[{id:"root",queryId,layout:"TABLE" as const,pageSize:20,orderBy:[]}],edges:[]};
   const entries=await Promise.all(g.nodes.map(async n=>[n.queryId,await apiRequest<Options>(`/queries/${n.queryId}/hierarchy/options`,{signal:controller.signal},accessToken)] as const));
   if(controller.signal.aborted)return;setOptions(Object.fromEntries(entries));setGraph(g);savedGraph.current=saved.graph?JSON.stringify(g):"";setRevision(saved.revision);setQueries(list.queries);setParent(g.root);
  }).catch(()=>{if(!controller.signal.aborted)setMessage("需由有效 SYSTEM_ADMIN 配置已發布且已確認欄位政策的 Query。929 尚未安裝或授權／版本不可驗證時停用；本頁不會執行 SQL 安裝。");});
  return()=>controller.abort();
 },[base,accessToken,queryId,reload]);
 async function add(){if(!graph||!child)return;setBusy(true);try{
  const query=Number(child),meta=options[query]??await apiRequest<Options>(`/queries/${query}/hierarchy/options`,{},accessToken);
  if(live.current!==identity)return;
  if(meta.parameters.some(p=>p.controlType==="MULTISELECT"))throw Error("多選映射尚不支援");setOptions(old=>({...old,[query]:meta}));
  const nodeId=graph.nodes.find(n=>n.queryId===query)?.id??`q${query}`;
  setGraph({...graph,nodes:graph.nodes.some(n=>n.id===nodeId)?graph.nodes:[...graph.nodes,{id:nodeId,queryId:query,layout:"TABLE",pageSize:20,orderBy:[]}],
   edges:[...graph.edges,{id:`edge${Date.now().toString(36)}`,from:parent,to:nodeId,label:"查看明細",trigger:"MORE",display:"PAGE",bindings:meta.parameters.map(p=>({field:"",parameter:p.name,type:p.dataType}))}]});
  setMessage("請選擇每層排序鍵及完整映射；只能綁定已通過資料政策的欄位；隱藏欄位須另行確認用途。");
 }catch{if(live.current!==identity)return;setMessage("子層不可用，請確認已發布、執行權限、平面 Report 欄位與既有參數型別；不支援 MULTISELECT 映射。");}finally{if(live.current===identity)setBusy(false);}}
 const patchNode=(id:string,p:Partial<Node>)=>graph&&setGraph({...graph,nodes:graph.nodes.map(n=>n.id===id?{...n,...p}:n)});
 const patchEdge=(id:string,p:Partial<Edge>)=>graph&&setGraph({...graph,edges:graph.edges.map(e=>e.id===id?{...e,...p}:e)});
 async function save(){if(!graph||!revision||busy)return;const issues=configurationIssues(graph,options,nameOf);if(issues.length){setMessage("請先修正下方設定問題。");return;}setBusy(true);setMessage("");try{
  const result=await apiRequest<{revision:string}>(base+"/configuration",{method:"PUT",body:JSON.stringify({graph,expectedRevision:revision})},accessToken);if(live.current!==identity)return;setRevision(result.revision);savedGraph.current=JSON.stringify(graph);setMessage("多層設定與稽核已儲存；Runtime 每層仍會重新驗權。");
 }catch(error){if(live.current!==identity)return;setRevision(null);
  const failure=error as {code?:string;requestId?:string};
  const code=typeof failure?.code==="string"&&/^[A-Z_0-9]{1,100}$/.test(failure.code)?failure.code:"";
  const requestId=typeof failure?.requestId==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(failure.requestId)?failure.requestId:"";
  const reason:Record<string,string>={HIERARCHY_MASTER_PANELS_INVALID:"主從式連動須有 1 至 4 組獨立末層明細。",HIERARCHY_PARAMETER_MAPPING_INVALID:"參數映射不完整或不符合子查詢定義。",HIERARCHY_MASKED_OR_HIDDEN_KEY:"排序或映射欄位不符合目前欄位授權。",HIERARCHY_AUTHORIZATION_CHANGED:"查詢授權或版本已異動。",HIERARCHY_GRAPH_INVALID:"多層查詢架構或設定不正確。"};
  setMessage(`未確認儲存成功。${reason[code]??"請確認設定、版本及權限。"}${code?`（${code}）`:""}${requestId?` Request ID: ${requestId}`:""} 請重新載入確認；不會自動重送。`);
 }finally{if(live.current===identity)setBusy(false);}}
 async function rebind(){
  if(!graph||!revision||revision==="MISSING"||busy||savedGraph.current!==JSON.stringify(graph))return;
  if(!window.confirm("確認各層 Query 已完成目前版本的核准與發布，並同步已儲存的多層設定？此操作不會替 Query 核准或發布。"))return;
  setBusy(true);setMessage("");
  try{
   const result=await apiRequest<{revision:string}>(base+"/configuration/rebind",{method:"POST",body:JSON.stringify({expectedRevision:revision})},accessToken,()=>live.current===identity);
   if(live.current!==identity)return;
   setRevision(result.revision);setMessage("已同步多層查詢的版本綁定；請重新開始查詢。");
  }catch(error){if(live.current!==identity)return;setRevision(null);setMessage(error instanceof Error?error.message:"版本同步未確認成功，請重新載入後確認。");}
  finally{if(live.current===identity)setBusy(false);}
 }
 const movePanel=(id:string,direction:number)=>{if(!graph)return;const edge=graph.edges.find(e=>e.id===id);if(!edge)return;const siblings=graph.edges.map((e,i)=>({e,i})).filter(x=>x.e.from===edge.from);const position=siblings.findIndex(x=>x.e.id===id),target=siblings[position+direction];if(!target)return;const edges=[...graph.edges],from=siblings[position]!.i;[edges[from],edges[target.i]]=[edges[target.i]!,edges[from]!];setGraph({...graph,edges});};
 const nameOf=(id:string)=>{const node=graph?.nodes.find(n=>n.id===id);return node?(queries.find(q=>q.id===node.queryId)?.name??`Query ${node.queryId}`):id;};
 const issues=graph?configurationIssues(graph,options,nameOf):[];
 return <section className="hierarchy-editor">
  <div className="hierarchy-heading section-title">
   <div><h2>第二階段：多層查詢設定</h2><p>設定各層查詢版型、分頁方式與父子參數關聯。每層 Query 皆須已發佈並通過權限與稽核驗證。</p></div>
   <div><button className="secondary-button" type="button" disabled={busy} onClick={()=>setReload(n=>n+1)}>重新載入多層設定</button><button className="secondary-button" type="button" disabled={busy||!graph||!revision||revision==="MISSING"||savedGraph.current!==JSON.stringify(graph)||issues.length>0} onClick={()=>void rebind()}>同步已儲存版本</button></div>
  </div>
  {message&&<p className="notice hierarchy-notice" role="status">{message}</p>}
  {graph&&<>
   <div className="hierarchy-config-section">
    <h3>查詢層級</h3>
    <div className="hierarchy-config-grid">{graph.nodes.map(n=><fieldset className="hierarchy-config-card" key={n.id}>
     <legend>{n.id===graph.root?"主層":"子層"} · {nameOf(n.id)}</legend>
     <div className="hierarchy-fields hierarchy-node-fields">
      <label>版型<select aria-label={`${n.id} 版型`} value={n.layout} onChange={e=>patchNode(n.id,{layout:e.target.value as Node['layout']})}><option value="TABLE">表格</option><option value="CARDS">行動卡片</option><option value="DETAIL">長文字明細</option><option value="MASTER_DETAIL">主從式連動</option></select></label>
      {n.layout==="DETAIL"&&<p className="hierarchy-wide field-hint">依已發布 Query 的顯示欄位與順序，逐筆完整呈現文字、原始換行與段落。建議每頁 1 筆病歷或報告。</p>}
      {n.layout==="MASTER_DETAIL"&&<><p className="hierarchy-wide field-hint">點選左側一筆資料，同步顯示 1 至 4 組子查詢。子查詢須為末層；順序、名稱、大小與參數映射在下方設定。</p><label>左側清單寬度（%）<select aria-label={`${n.id} 左側清單寬度`} value={n.masterWidth??30} onChange={e=>patchNode(n.id,{masterWidth:Number(e.target.value)})}>{[25,30,35,40,45,50,55,60].map(v=><option key={v} value={v}>{v}%</option>)}</select></label></>}
      <label>每頁筆數<input aria-label={`${n.id} 每頁筆數`} type="number" min={1} max={100} disabled={n.singlePageMode===true} value={n.pageSize} onChange={e=>patchNode(n.id,{pageSize:Number(e.target.value)})}/></label>
      {(n.singlePageMode||n.id!==graph.root&&!graph.edges.some(e=>e.from===n.id)&&n.layout!=="MASTER_DETAIL")&&<label className="hierarchy-wide"><span><input type="checkbox" checked={n.singlePageMode===true} onChange={e=>patchNode(n.id,{singlePageMode:e.target.checked})}/> 少量明細優先單頁</span><small className="field-hint">最多每頁 100 筆，超過則自動分頁；共用工作站固定分頁政策優先，Dataset 筆數上限仍有效。</small></label>}
      <div className="hierarchy-wide">
       <div>
        <strong>隱藏欄位伺服器用途</strong>
        <p className="field-hint">只允許目前資料政策已核准的原始欄位。勾選不會將欄位顯示於查詢畫面。</p>
        {!(options[n.queryId]?.columns.some(c=>c.isVisible===false)||n.hiddenMappingKeys?.length||n.hiddenSortKeys?.length)&&<p className="field-hint">目前沒有可用的隱藏欄位。請確認 Report Designer 已取消欄位顯示、未設定群組或彙總，並重新核准發佈及載入多層設定。</p>}
        {[...new Set([...(options[n.queryId]?.columns.filter(c=>c.isVisible===false).map(c=>c.name)??[]),...(n.hiddenMappingKeys??[]),...(n.hiddenSortKeys??[])])].map(k=>{const candidate=options[n.queryId]?.columns.find(c=>c.name===k&&c.canBind&&c.isVisible===false);return <div className="hierarchy-fields" key={k}>
         <span>{candidate?.label??k}（隱藏）</span>
         {(["hiddenMappingKeys","hiddenSortKeys"] as const).map(purpose=><label key={purpose}><input type="checkbox" checked={n[purpose]?.includes(k)??false} disabled={!candidate&&!n[purpose]?.includes(k)||!n[purpose]?.includes(k)&&(n[purpose]?.length??0)>=(purpose==="hiddenSortKeys"?8:100)} onChange={e=>patchNode(n.id,{[purpose]:e.target.checked?[...(n[purpose]??[]),k]:(n[purpose]??[]).filter(v=>v!==k)})}/>{purpose==="hiddenMappingKeys"?"允許參數映射":"允許排序"}</label>)}
        </div>;})}
       </div>
       <strong>伺服器組合排序鍵</strong>
       <p className="field-hint">依序排序（最多 8 欄）；組合鍵須能唯一識別每筆紀錄。舊設定未指定方向時維持 ASC。</p>
       {n.orderBy.map((key,index)=><div className="hierarchy-fields hierarchy-order-key-row" key={index}>
        <label>第 {index+1} 欄<select aria-label={`${n.id} 排序鍵 ${index+1}`} value={key} onChange={e=>patchNode(n.id,{orderBy:n.orderBy.map((v,i)=>i===index?e.target.value:v)})}><option value="">請選擇穩定鍵</option>{options[n.queryId]?.columns.filter(c=>canUseKey(n,c,"sort")&&(!n.orderBy.includes(c.name)||c.name===key)).map(c=><option key={c.name} value={c.name}>{c.label}</option>)}</select></label>
        <label>方向<select aria-label={`${n.id} 排序方向 ${index+1}`} value={n.orderDirections?.[index]??"ASC"} onChange={e=>patchNode(n.id,{orderDirections:n.orderBy.map((_,i)=>i===index?e.target.value as "ASC"|"DESC":n.orderDirections?.[i]??"ASC")})}><option value="ASC">ASC（小到大）</option><option value="DESC">DESC（大到小）</option></select></label>
        <button type="button" className="secondary-button" onClick={()=>patchNode(n.id,{orderBy:n.orderBy.filter((_,i)=>i!==index),orderDirections:n.orderBy.length>1?n.orderBy.map((_,i)=>n.orderDirections?.[i]??"ASC").filter((_,i)=>i!==index):undefined})}>移除排序鍵</button>
       </div>)}
       {n.orderBy.length<8&&<label>新增排序鍵<select aria-label={`${n.id} 新增排序鍵`} value="" onChange={e=>{if(e.target.value)patchNode(n.id,{orderBy:[...n.orderBy,e.target.value],orderDirections:[...n.orderBy.map((_,i)=>n.orderDirections?.[i]??"ASC"),"ASC"]});}}><option value="">請選擇欄位</option>{options[n.queryId]?.columns.filter(c=>canUseKey(n,c,"sort")&&!n.orderBy.includes(c.name)).map(c=><option key={c.name} value={c.name}>{c.label}</option>)}</select></label>}
      </div>
     </div>
    </fieldset>)}</div>
   </div>
   <div className="hierarchy-config-section">
    <h3>新增父子關聯</h3>
    <div className="hierarchy-fields hierarchy-add-fields">
     <label>父層 Query<select aria-label="父層 Query" value={parent} onChange={e=>setParent(e.target.value)}>{graph.nodes.map(n=><option key={n.id} value={n.id}>{nameOf(n.id)}</option>)}</select></label>
     <label>子層 Query<select aria-label="子層 Query" value={child} onChange={e=>setChild(e.target.value)}><option value="">請選擇已發布 Query</option>{queries.map(q=><option key={q.id} value={q.id}>{q.name}</option>)}</select></label>
     <button className="secondary-button" type="button" disabled={busy||!child} onClick={()=>void add()}>新增父子關聯</button>
    </div>
   </div>
   <div className="hierarchy-config-section">
    <h3>父子關聯與參數映射</h3>
    {!graph.edges.length&&<p className="hierarchy-hint">尚未建立父子關聯，請先從上方新增。</p>}
    <div className="hierarchy-edge-list">{graph.edges.map(edge=>{const n=graph.nodes.find(n=>n.id===edge.from)!;const fields=options[n.queryId]?.columns.filter(c=>canUseKey(n,c,"map"))??[];const hiddenCandidates=options[n.queryId]?.columns.filter(c=>c.isVisible===false&&c.canBind)??[];const triggerFields=options[n.queryId]?.columns.filter(c=>canUseKey(n,c,"trigger"))??[];return <fieldset className="hierarchy-config-card hierarchy-edge-card" key={edge.id}>
     <legend>{nameOf(edge.from)} → {nameOf(edge.to)}</legend>
     <div className="hierarchy-fields hierarchy-edge-fields">
      <label>操作名稱<input aria-label={`${edge.id} 操作名稱`} value={edge.label} onChange={e=>patchEdge(edge.id,{label:e.target.value})}/></label>
      {n.layout==="MASTER_DETAIL"?<><label>區域高度（px）<select aria-label={`${edge.id} 區域高度`} value={edge.panelHeight??360} onChange={e=>patchEdge(edge.id,{panelHeight:Number(e.target.value)})}>{[160,240,360,480,600,720,900].map(v=><option key={v} value={v}>{v}</option>)}</select></label><div className="hierarchy-panel-order"><button type="button" className="secondary-button" onClick={()=>movePanel(edge.id,-1)} disabled={graph.edges.filter(e=>e.from===edge.from)[0]?.id===edge.id}>上移區域</button><button type="button" className="secondary-button" onClick={()=>movePanel(edge.id,1)} disabled={graph.edges.filter(e=>e.from===edge.from).at(-1)?.id===edge.id}>下移區域</button></div></>:<>
      <label>觸發方式<select aria-label={`${edge.id} 觸發`} value={edge.trigger} onChange={e=>{const trigger=e.target.value as Edge['trigger'];const {column,...rest}=edge;patchEdge(edge.id,trigger==="COLUMN"?{trigger,column:triggerFields[0]?.name??""}:{...rest,trigger,column:undefined});}}><option value="ROW">整列</option><option value="COLUMN">指定欄位</option><option value="MORE">每列更多操作</option></select></label>
      {edge.trigger==="COLUMN"&&<label>觸發欄位<select value={edge.column??""} onChange={e=>patchEdge(edge.id,{column:e.target.value})}>{triggerFields.map(f=><option key={f.name}>{f.name}</option>)}</select></label>}
      <label>明細顯示<select aria-label={`${edge.id} 明細顯示`} value={edge.display} onChange={e=>patchEdge(edge.id,{display:e.target.value as Edge['display']})}><option value="PAGE">整頁</option><option value="PANEL">右側面板</option><option value="MODAL">彈出視窗</option></select></label></>}
     </div>
     {edge.bindings.length>0&&<div className="hierarchy-mapping">
      <h4>參數映射</h4>
      {hiddenCandidates.length>0&&<div className="hierarchy-hidden-mapping">
       <p className="field-hint">父層隱藏欄位須先確認用途，才會成為下方映射選項；欄位不會顯示於查詢畫面。</p>
       {hiddenCandidates.map(candidate=><label key={candidate.name}><span><input type="checkbox" checked={n.hiddenMappingKeys?.includes(candidate.name)??false} disabled={!n.hiddenMappingKeys?.includes(candidate.name)&&(n.hiddenMappingKeys?.length??0)>=100} onChange={e=>patchNode(n.id,{hiddenMappingKeys:e.target.checked?[...(n.hiddenMappingKeys??[]),candidate.name]:(n.hiddenMappingKeys??[]).filter(k=>k!==candidate.name)})}/> {candidate.label}（{candidate.name}）允許參數映射</span></label>)}
      </div>}
      {hiddenCandidates.length===0&&<p className="field-hint">目前沒有可用隱藏映射欄位；若剛修改 Report 版面，請確認已重新核准發佈，並重新載入多層設定。</p>}
      <div className="hierarchy-fields hierarchy-mapping-fields">{edge.bindings.map((b,i)=><label key={b.parameter}><span>父欄位 → {b.parameter} <small className="field-hint">（{b.type}）</small></span><select aria-label={`映射 ${edge.id} ${b.parameter}`} value={b.field} onChange={e=>patchEdge(edge.id,{bindings:edge.bindings.map((v,j)=>i===j?{...v,field:e.target.value}:v)})}><option value="">請選擇</option>{fields.map(f=><option key={f.name} value={f.name}>{f.label}{f.isVisible===false?"（隱藏）":""}</option>)}{hiddenCandidates.filter(f=>!canUseKey(n,f,"map")).map(f=><option key={f.name} value={f.name} disabled>{f.label}（隱藏，請先允許參數映射）</option>)}</select></label>)}</div>
     </div>}
     <div className="hierarchy-edge-actions"><button className="secondary-button hierarchy-remove-button" type="button" onClick={()=>{const edges=graph.edges.filter(e=>e.id!==edge.id),keep=new Set([graph.root]);let previous=0;while(keep.size!==previous){previous=keep.size;for(const e of edges)if(keep.has(e.from))keep.add(e.to);}setGraph({...graph,nodes:graph.nodes.filter(n=>keep.has(n.id)),edges:edges.filter(e=>keep.has(e.from)&&keep.has(e.to))});setParent(graph.root);}}>移除此關聯</button></div>
    </fieldset>;})}</div>
   </div>
   {issues.length>0&&<section className="form-error" aria-label="多層查詢設定檢查"><strong>尚有設定待完成</strong><ul>{issues.map(issue=><li key={issue}>{issue}</li>)}</ul></section>}
    <div className="hierarchy-save-bar"><p className="hierarchy-hint">{busy?"正在處理設定，請勿重複提交。":"儲存設定後，每層查詢仍會依目前的權限與版本重新驗證。"}</p><button className="primary-button" type="button" disabled={busy||revision===null||issues.length>0} onClick={()=>void save()}>{busy?"處理中…":"儲存多層查詢設定"}</button></div>
  </>}
 </section>;
}
