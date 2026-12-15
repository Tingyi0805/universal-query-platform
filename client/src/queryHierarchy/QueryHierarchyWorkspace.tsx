import {useEffect,useRef,useState,type FormEvent} from "react";
import {apiRequest} from "../api/client";
import {WorkstationIdentity} from "../security/workstationIdentity";
import {pageSizeOptions} from "../security/workstationPagePolicy";
import {TouchQueryInput} from "../components/TouchQueryInput";
import "./hierarchy.css";
type Controls={page:number;pageSize?:number;search:{column:string;text:string}|null;sort:{column:string;direction:"ASC"|"DESC"}|null};
type View={contextId:string;expiresAtUtc:string;depth:number;trail:string[];query:{name:string};layout:"TABLE"|"CARDS"|"DETAIL"|"MASTER_DETAIL";masterWidth?:number;controls:Controls;pageSizeFixed?:boolean;singlePageMode?:boolean;recoveredAncestor?:boolean;
 result:{columns:{name:string}[];rows:Record<string,unknown>[]};pagination:{page:number;pageSize:number;totalRows:number;totalPages:number;capped:boolean};
 columns:{key:string;name:string;label:string;canFilter:boolean;alignment:string}[];rowRefs:string[];
 actions:{id:string;label:string;trigger:"ROW"|"COLUMN"|"MORE";display:"PAGE"|"PANEL"|"MODAL";panelHeight?:number;columnKey:string|null}[]};
const ref=/^[A-Za-z0-9_-]{43}$/;
function checked(v:View):View{
 if(!v||!ref.test(v.contextId)||!Number.isFinite(Date.parse(v.expiresAtUtc))||Date.parse(v.expiresAtUtc)<=Date.now()||!Number.isInteger(v.depth)||v.depth<1||v.depth>5||
  !["TABLE","CARDS","DETAIL","MASTER_DETAIL"].includes(v.layout)||!Array.isArray(v.trail)||v.trail.length!==v.depth||!Array.isArray(v.result?.rows)||v.result.rows.length>100||
  !Array.isArray(v.rowRefs)||v.rowRefs.length!==v.result.rows.length||v.rowRefs.some(r=>!ref.test(r))||!Array.isArray(v.columns)||!Array.isArray(v.actions)||
  ![v.pagination?.page,v.pagination?.pageSize,v.pagination?.totalRows,v.pagination?.totalPages].every(Number.isSafeInteger)||
  v.pagination.page<1||v.pagination.pageSize<1||v.pagination.pageSize>100||v.pagination.totalRows<0||v.pagination.page>v.pagination.totalPages||
  v.columns.some(c=>!/^c[0-9]{1,3}$/.test(c.key)||typeof c.name!=="string"||typeof c.label!=="string")||
  v.actions.some(a=>!["ROW","COLUMN","MORE"].includes(a.trigger)||!["PAGE","PANEL","MODAL"].includes(a.display)))throw Error("HIERARCHY_RESPONSE_INVALID");
 return v;
}
type MasterPanel=Pick<View,"query"|"result"|"columns"|"pagination"|"singlePageMode">&{id:string;label:string;layout:"TABLE"|"CARDS"|"DETAIL"};
type MasterSelection={contextId:string;expiresAtUtc:string;rowRef:string;panels:MasterPanel[]};
function checkedMaster(v:MasterSelection,parent:View,rowRef:string,expectedPages?:Record<string,number>):MasterSelection{
 if(!v||v.contextId!==parent.contextId||v.rowRef!==rowRef||!Number.isFinite(Date.parse(v.expiresAtUtc))||Date.parse(v.expiresAtUtc)<=Date.now()||
  !Array.isArray(v.panels)||v.panels.length<1||v.panels.length>4||v.panels.length!==parent.actions.length||
  v.panels.some((p,i)=>!p||p.id!==parent.actions[i]?.id||typeof p.label!=="string"||typeof p.query?.name!=="string"||
   !["TABLE","CARDS","DETAIL"].includes(p.layout)||!Array.isArray(p.result?.rows)||p.result.rows.length>100||
   !Array.isArray(p.columns)||p.columns.some(c=>!/^c[0-9]{1,3}$/.test(c.key)||typeof c.name!=="string"||typeof c.label!=="string")||
   ![p.pagination?.page,p.pagination?.pageSize,p.pagination?.totalRows,p.pagination?.totalPages].every(Number.isSafeInteger)||
   p.pagination.page!==(expectedPages?.[p.id]??1)||p.pagination.page<1||p.pagination.page>p.pagination.totalPages||p.pagination.pageSize<1||p.pagination.pageSize>100||p.pagination.totalRows<0||p.pagination.totalPages<1))
  throw Error("HIERARCHY_RESPONSE_INVALID");
 return v;
}
const safeSize=(value:number|undefined,min:number,max:number,fallback:number)=>Number.isInteger(value)&&value!>=min&&value!<=max?value!:fallback;
function MasterResults({view,selection,busy,onSelect,onSort,onPanelPage}:{view:View;selection:MasterSelection|null;busy:boolean;onSelect:(i:number)=>void;onSort:(key:string)=>void;onPanelPage:(id:string,page:number)=>void}){
 return <div className="hierarchy-master" style={{"--master-width":safeSize(view.masterWidth,25,60,30)+"%"} as import("react").CSSProperties}>
  <section className="hierarchy-master-list" aria-label="主查詢清單">
   <div className="hierarchy-master-sort">{view.columns.filter(c=>c.canFilter).map(c=><button key={c.key} type="button" className="secondary-button" disabled={busy} onClick={()=>onSort(c.key)}>{c.label} {view.controls.sort?.column===c.key?(view.controls.sort.direction==="ASC"?"↑":"↓"):"↕"}</button>)}</div>
   {view.result.rows.map((row,i)=><button key={view.rowRefs[i]} type="button" className="hierarchy-master-row" aria-pressed={selection?.rowRef===view.rowRefs[i]} disabled={busy} onClick={()=>onSelect(i)}>{view.columns.map(c=><span key={c.key}><small>{c.label}</small><span>{row[c.name]==null?"—":String(row[c.name])}</span></span>)}</button>)}
  </section>
  <div className="hierarchy-master-panels" aria-label="連動明細">
   {!selection&&<p role="status" className="hierarchy-hint">{busy?"正在取得關聯明細…":"請選擇左側資料，以顯示關聯明細。"}</p>}
   {selection?.panels.map((p,i)=><section className="hierarchy-master-panel" key={p.id} aria-label={p.label}>
    <header><h3>{p.label}</h3><span>{p.query.name} · 共 {p.pagination.totalRows} 筆</span></header>
    <div className="hierarchy-master-scroll" style={{maxHeight:safeSize(view.actions[i]?.panelHeight,160,900,360)}}>
     {p.layout==="TABLE"?<div className="runtime-table-wrap hierarchy-table-shell"><table><thead><tr>{p.columns.map(c=><th key={c.key}>{c.label}</th>)}</tr></thead><tbody>{p.result.rows.map((row,index)=><tr key={index}>{p.columns.map(c=><td key={c.key}>{row[c.name]==null?"—":String(row[c.name])}</td>)}</tr>)}</tbody></table></div>:<div className={p.layout==="DETAIL"?"hierarchy-cards hierarchy-detail":"hierarchy-cards"}>{p.result.rows.map((row,index)=><article key={index}><dl>{p.columns.map(c=><div key={c.key}><dt>{c.label}</dt><dd>{row[c.name]==null?"—":String(row[c.name])}</dd></div>)}</dl></article>)}</div>}
     {!p.result.rows.length&&<p className="hierarchy-hint">本區域沒有符合條件的資料。</p>}
    </div>
    {(!p.singlePageMode||p.pagination.totalPages>1)&&<nav className="hierarchy-panel-pagination" aria-label={p.label+" 分頁"}>
     <button type="button" className="secondary-button" disabled={busy||p.pagination.page<=1} onClick={()=>onPanelPage(p.id,p.pagination.page-1)}>上一頁</button>
     <span>第 {p.pagination.page} / {p.pagination.totalPages} 頁</span>
     <button type="button" className="secondary-button" disabled={busy||p.pagination.page>=p.pagination.totalPages} onClick={()=>onPanelPage(p.id,p.pagination.page+1)}>下一頁</button>
    </nav>}
    {p.pagination.capped&&<p className="hierarchy-hint">已達 Dataset 筆數上限，並非來源全部資料。</p>}
   </section>)}
  </div>
 </div>;
}
type PinContext={sessionId:string;csrfToken:string};
export type QueryFontSize="small"|"medium"|"large"|"extra-large";
type FontPreference={fullscreenControl?:import("react").ReactNode;refreshSeconds?:number;refreshControl?:import("react").ReactNode;fontSize?:QueryFontSize;onFontSizeChange?:(size:QueryFontSize)=>void;onContextExpired?:()=>void};
export function QueryFontSizeSelect({value,onChange,ariaLabel="字體大小"}:{value:QueryFontSize;onChange:(size:QueryFontSize)=>void;ariaLabel?:string}){
 return <label className="hierarchy-font-control">字體大小<select aria-label={ariaLabel} value={value} onChange={e=>onChange(e.target.value as QueryFontSize)}><option value="small">小</option><option value="medium">中</option><option value="large">大</option><option value="extra-large">特大</option></select></label>;
}
function hierarchyPath(queryId:number,pin?:PinContext){return `${pin?"/workstations/current":""}/queries/${queryId}/hierarchy`;}
function pinOptions(pin?:PinContext):RequestInit{return pin?{credentials:"same-origin",headers:{"x-workstation-csrf":pin.csrfToken}}:{};}
export function QueryHierarchyWorkspace({rootQueryId,values,accessToken,onExit,pinSession,onLock,fontSize:preferredFontSize,onFontSizeChange,onContextExpired,refreshSeconds=0,refreshControl,fullscreenControl}:{rootQueryId:number;values:Record<string,unknown>;accessToken:string|null;onExit:()=>void;pinSession?:PinContext;onLock?:()=>void}&FontPreference){
 const base=hierarchyPath(rootQueryId,pinSession),[view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [selection,setSelection]=useState<MasterSelection|null>(null);
 const [recovering,setRecovering]=useState(false);
 const [updatedAt,setUpdatedAt]=useState<number|null>(null);
 const requesting=useRef(false);
 const [localFontSize,setLocalFontSize]=useState<QueryFontSize>("medium");
 const fontSize=preferredFontSize??localFontSize,setFontSize=onFontSizeChange??setLocalFontSize;
 const [mode,setMode]=useState<"PAGE"|"PANEL"|"MODAL">("PAGE"),[searchColumn,setSearchColumn]=useState(""),[searchText,setSearchText]=useState("");
 const fence=useRef(new WorkstationIdentity()),context=useRef<string|null>(null),epoch=useRef(0),alive=useRef(true),expiry=useRef<ReturnType<typeof setTimeout>|null>(null);
 const container=useRef<HTMLElement|null>(null);
 useEffect(()=>{if(view&&mode!=="PAGE")container.current?.focus();},[view?.depth,mode]);
 const exit=useRef(onExit);exit.current=onExit;
 function discard(reason="已停止查詢，請重新登入或回主層。"){
  const old=context.current;context.current=null;epoch.current++;fence.current.clear();if(expiry.current)clearTimeout(expiry.current);
  requesting.current=false;setRecovering(false);setUpdatedAt(null);setView(null);setSelection(null);setSearchText("");setSearchColumn("");setBusy(false);setMessage(reason);setMode("PAGE");
  if(old)void apiRequest(base+`/contexts/${old}`,{...pinOptions(pinSession),method:"DELETE",keepalive:true,body:"{}"},pinSession?null:accessToken,()=>false).catch(()=>{});
 }
 function expire(){
  if(!alive.current)return;
  if(pinSession&&onContextExpired){discard("");exit.current();onContextExpired();return;}
  if(pinSession&&onLock){discard("");onLock();return;}
  discard("查詢階層已到期，已清除資料；請重新回主層。");
 }
 async function request(path:string,body:unknown,display?:"PAGE"|"PANEL"|"MODAL",master?:{parent:View;rowRef:string;expectedPages?:Record<string,number>}){
  if(requesting.current||document.hidden)return;
  requesting.current=true;const current=++epoch.current;fence.current.clear();setBusy(true);if(!master)setView(null);setSelection(null);setMessage("");
  try{
   if(master){
    const selected=checkedMaster(await fence.current.run(signal=>apiRequest<MasterSelection>(base+path,{...pinOptions(pinSession),method:"POST",signal,body:JSON.stringify(body)},pinSession?null:accessToken,()=>!pinSession&&alive.current&&current===epoch.current)),master.parent,master.rowRef,master.expectedPages);
    if(!alive.current||epoch.current!==current)return;
    context.current=selected.contextId;setRecovering(false);setSelection(selected);setView({...master.parent,expiresAtUtc:selected.expiresAtUtc});setUpdatedAt(Date.now());
    if(expiry.current)clearTimeout(expiry.current);
    expiry.current=setTimeout(()=>{if(alive.current&&context.current===selected.contextId)expire();},Math.min(2147483647,Date.parse(selected.expiresAtUtc)-Date.now()));
    return;
   }
   const v=checked(await fence.current.run(signal=>apiRequest<View>(base+path,{...pinOptions(pinSession),method:"POST",signal,body:JSON.stringify(body)},pinSession?null:accessToken,()=>!pinSession&&alive.current&&current===epoch.current)));
   if(!alive.current||epoch.current!==current)return;context.current=v.contextId;setRecovering(false);setView(v);setUpdatedAt(Date.now());setSearchColumn(v.controls.search?.column??v.columns.find(c=>c.canFilter)?.key??"");setSearchText(v.controls.search?.text??"");
   if(display)setMode(display);if(v.depth===1||v.recoveredAncestor)setMode("PAGE");if(v.recoveredAncestor)setMessage("上層來源資料已異動，已返回可重新選取的層級；請重新選取資料。");if(expiry.current)clearTimeout(expiry.current);
   expiry.current=setTimeout(()=>{if(alive.current&&context.current===v.contextId)expire();},Math.min(2147483647,Date.parse(v.expiresAtUtc)-Date.now()));
  }catch(error){if(alive.current&&epoch.current===current){
   const details=error as {code?:unknown;requestId?:unknown;status?:unknown}|null;
   const code=typeof details?.code==="string"&&/^[A-Z][A-Z0-9_]{1,95}$/.test(details.code)?details.code:"";
   if(pinSession&&onLock&&(details?.status===401||code==="PIN_SESSION_INVALID")){discard("");onLock();return;}
   if(pinSession&&(code==="HIERARCHY_CONTEXT_EXPIRED"||(path!=="/contexts"&&code==="HIERARCHY_CONTEXT_NOT_FOUND"))){expire();return;}
   const requestId=typeof details?.requestId==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(details.requestId)?details.requestId:"";
   if(code==="HIERARCHY_SOURCE_PAGE_CHANGED"&&details?.status===409&&context.current&&path.startsWith(`/contexts/${context.current}/`)){
    setView(null);setSelection(null);setUpdatedAt(null);setSearchText("");setSearchColumn("");setRecovering(true);
    setMessage("來源資料已異動，舊資料與連動明細已清除。可重新整理目前層級，不需直接返回主層。"+(requestId?" Request ID: "+requestId:""));return;
   }
   const reason=code==="HIERARCHY_NON_UNIQUE_ORDER"?"排序鍵有重複，請管理者設定可唯一識別每列的欄位。":
    code==="HIERARCHY_SOURCE_PAGE_CHANGED"?"來源資料已異動，請重新回主層。":
    code==="HIERARCHY_PAGING_UNSUPPORTED"?"目前資料來源或 SQL 不支援此分頁方式，請管理者確認。":
    code==="HIERARCHY_PAGING_TIMEOUT"?"來源分頁驗證逾時，請管理者確認查詢範圍與效能。":
    code==="HIERARCHY_SAVED_BINDING_STALE"?"Query 或 Dataset 已異動，請管理者重新儲存多層設定。":
    "授權、版本、政策、稽核或來源查詢無法驗證時停止交付。";
   discard("多層查詢未完成。"+reason+"請重新回主層，不會自動重送。"+(code?"（"+code+"）":"")+(requestId?" Request ID: "+requestId:""));
  }}
  finally{if(alive.current&&epoch.current===current){requesting.current=false;setBusy(false);}}
 }
 useEffect(()=>{
  alive.current=true;const purge=()=>discard(),hidden=()=>{if(document.hidden)purge();};
  const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("uqp-workstation-identity"):null;
  if(channel)channel.onmessage=()=>window.dispatchEvent(new Event("uqp-interactive-clear"));
  window.addEventListener("uqp-interactive-clear",purge);window.addEventListener("uqp-hierarchy-close",purge);window.addEventListener("offline",purge);window.addEventListener("pagehide",purge);document.addEventListener("visibilitychange",hidden);
  // Defer until mount settles: React StrictMode's setup/cleanup replay must
  // cancel the first start, not create/audit the same root request twice.
  const startup=window.setTimeout(()=>void request("/contexts",{values}),0);
  return()=>{window.clearTimeout(startup);alive.current=false;discard("");channel?.close();window.removeEventListener("uqp-interactive-clear",purge);window.removeEventListener("uqp-hierarchy-close",purge);window.removeEventListener("offline",purge);window.removeEventListener("pagehide",purge);document.removeEventListener("visibilitychange",hidden);};
 },[rootQueryId,accessToken,pinSession?.sessionId,pinSession?.csrfToken]);
 useEffect(()=>{
  if(!view||busy||!pinSession||refreshSeconds<=0)return;
  const timer=window.setTimeout(()=>{if(!document.hidden&&!requesting.current)void request(`/contexts/${view.contextId}/refresh`,{});},refreshSeconds*1000);
  return()=>window.clearTimeout(timer);
 },[view,busy,refreshSeconds,pinSession?.sessionId]);
 const go=(edge:View["actions"][number],i:number)=>{if(view&&!busy)void request(`/contexts/${view.contextId}/navigate`,{edge:edge.id,rowRef:view.rowRefs[i]},edge.display);};
 const back=()=>{if(view&&!busy)void request(`/contexts/${view.contextId}/back`,{},"PAGE");};
 const page=(controls:Controls)=>{if(view&&!busy)void request(`/contexts/${view.contextId}/page`,controls);};
 const search=(e:FormEvent)=>{e.preventDefault();if(view)page({...view.controls,page:1,search:searchText?{column:searchColumn,text:searchText}:null});};
 const actions=(i:number)=><>{view?.actions.filter(a=>a.trigger==="MORE").length?<details onClick={e=>e.stopPropagation()}><summary className="secondary-button hierarchy-more-trigger">更多操作</summary>{view.actions.filter(a=>a.trigger==="MORE").map(a=><button className="secondary-button" key={a.id} type="button" disabled={busy} onClick={()=>go(a,i)}>{a.label}</button>)}</details>:null}</>;
 const cell=(row:Record<string,unknown>,c:View["columns"][number],i:number)=>{const action=view?.actions.find(a=>a.trigger==="COLUMN"&&a.columnKey===c.key),value=row[c.name];return action?<button className="hierarchy-cell-link" type="button" onClick={e=>{e.stopPropagation();go(action,i);}}>{value==null?"—":String(value)}</button>:value==null?"—":String(value);};
 return <section ref={container} tabIndex={-1} onKeyDown={e=>{if(mode!=="MODAL")return;if(e.key==="Escape"&&view&&view.depth>1){e.preventDefault();back();}if(e.key==="Tab"){const nodes=container.current?.querySelectorAll<HTMLElement>("button:not(:disabled),input,select,summary,[tabindex=\"0\"]");if(nodes?.length){const first=nodes[0]!,last=nodes[nodes.length-1]!;if(e.shiftKey&&(document.activeElement===first||document.activeElement===container.current)){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}}}} className={`hierarchy-workspace hierarchy-layer-${mode}${mode==="PAGE"&&pinSession?" hierarchy-page-full":mode==="PAGE"&&view&&view.depth>1?" hierarchy-page-detail":""}`} data-font-size={fontSize} role={mode==="PAGE"?"region":"dialog"} aria-modal={mode==="MODAL"?true:undefined} aria-label="多層資料查詢" aria-busy={busy}>
 <div className="hierarchy-heading section-title hierarchy-runtime-heading">
  <div><p className="hierarchy-eyebrow">多層資料查詢{view&&` · 第 ${view.depth} 層`}</p><h2>{view?.query.name??"多層資料查詢"}</h2>{view&&<p className="hierarchy-breadcrumb">{view.trail.join(" ／ ")}</p>}</div>
  <nav className="hierarchy-toolbar" aria-label="查詢層級操作"><QueryFontSizeSelect value={fontSize} onChange={setFontSize}/>{refreshControl}{fullscreenControl}<button type="button" className="secondary-button" disabled={busy||!view} onClick={()=>{if(view)void request(`/contexts/${view.contextId}/refresh`,{});}}>重新整理本層</button>{pinSession&&onLock&&<button className="secondary-button" type="button" onClick={()=>{discard("");onLock();}}>鎖定工作站並切換人員</button>}<button className="secondary-button" type="button" disabled={busy||!view||view.depth<2} onClick={back}>返回上一層</button><button className="secondary-button" type="button" onClick={()=>{discard("");exit.current();}}>關閉並清除查詢</button></nav>
 </div>
 {message&&<p className="form-error hierarchy-notice" role="alert">{message}</p>}{busy&&<p className="notice hierarchy-notice" role="status">伺服器驗權、查詢及稽核中…</p>}
 {!view&&!busy&&(recovering&&context.current?<div className="hierarchy-toolbar"><button className="primary-button" type="button" onClick={()=>{if(context.current)void request(`/contexts/${context.current}/refresh`,{});}}>重新整理目前層級</button><button className="secondary-button" type="button" onClick={()=>{discard("");void request("/contexts",{values},"PAGE");}}>重新回主層</button></div>:<button className="primary-button" type="button" onClick={()=>void request("/contexts",{values},"PAGE")}>重新回主層</button>)}
 {view&&<><form className="hierarchy-search" onSubmit={search}><label>搜尋欄位<select aria-label="本層搜尋欄位" value={searchColumn} onChange={e=>setSearchColumn(e.target.value)}>{view.columns.filter(c=>c.canFilter).map(c=><option key={c.key} value={c.key}>{c.label}</option>)}</select></label>{pinSession?<TouchQueryInput key={`${view.contextId}:${view.depth}:${view.trail.join("/")}:${searchColumn}`} label="搜尋" ariaLabel="本層搜尋" placeholder="輸入搜尋條件" value={searchText} maxLength={200} disabled={busy} onChange={setSearchText}/>:<label>搜尋<input aria-label="本層搜尋" placeholder="輸入搜尋條件" value={searchText} maxLength={200} onChange={e=>setSearchText(e.target.value)}/></label>}<button className="primary-button" disabled={busy||!searchColumn} type="submit">伺服器搜尋</button></form>
 <div className="hierarchy-results-heading"><h3>查詢結果</h3>{updatedAt!==null&&<span>最後更新時間：{new Date(updatedAt).toLocaleTimeString("zh-TW")}</span>}<span>共 {view.pagination.totalRows.toLocaleString()} 筆 · 每頁 {view.pagination.pageSize} 筆</span></div>
 {view.layout==="MASTER_DETAIL"?<MasterResults view={view} selection={selection} busy={busy} onSelect={i=>{const rowRef=view.rowRefs[i];if(rowRef&&!busy)void request(`/contexts/${view.contextId}/master`,{rowRef},undefined,{parent:view,rowRef});}} onSort={key=>page({...view.controls,page:1,sort:{column:key,direction:view.controls.sort?.column===key&&view.controls.sort.direction==="ASC"?"DESC":"ASC"}})} onPanelPage={(panelId,next)=>{if(!selection||busy)return;const rowRef=selection.rowRef,expectedPages=Object.fromEntries(selection.panels.map(p=>[p.id,p.id===panelId?next:p.pagination.page]));void request(`/contexts/${view.contextId}/master`,{rowRef,panelId,page:next},undefined,{parent:view,rowRef,expectedPages});}}/>:view.layout==="TABLE"?<div className="runtime-table-wrap hierarchy-table-shell"><table><thead><tr>{view.columns.map(c=><th key={c.key} aria-sort={view.controls.sort?.column===c.key?(view.controls.sort.direction==="ASC"?"ascending":"descending"):undefined}>{c.canFilter?<button className="runtime-sort-button hierarchy-sort-button" type="button" onClick={()=>page({...view.controls,page:1,sort:{column:c.key,direction:view.controls.sort?.column===c.key&&view.controls.sort.direction==="ASC"?"DESC":"ASC"}})}>{c.label} {view.controls.sort?.column===c.key?(view.controls.sort.direction==="ASC"?"↑":"↓"):"↕"}</button>:c.label}</th>)}{view.actions.some(a=>a.trigger==="MORE")&&<th>操作</th>}</tr></thead><tbody>{view.result.rows.map((row,i)=>{const action=view.actions.find(a=>a.trigger==="ROW");return <tr key={view.rowRefs[i]} tabIndex={action?0:undefined} onClick={()=>action&&go(action,i)} onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")&&action){e.preventDefault();go(action,i);}}}>{view.columns.map(c=><td key={c.key} className={c.alignment==="RIGHT"?"hierarchy-align-right":c.alignment==="CENTER"?"hierarchy-align-center":undefined}>{cell(row,c,i)}</td>)}{view.actions.some(a=>a.trigger==="MORE")&&<td>{actions(i)}</td>}</tr>;})}</tbody></table></div>:
 <div className={view.layout==="DETAIL"?"hierarchy-cards hierarchy-detail":"hierarchy-cards"}>{view.result.rows.map((row,i)=><article key={view.rowRefs[i]}>{view.actions.filter(a=>a.trigger==="ROW").map(a=><button className="primary-button" key={a.id} type="button" onClick={()=>go(a,i)}>{a.label}</button>)}<dl>{view.columns.map(c=><div key={c.key}><dt>{c.label}</dt><dd>{cell(row,c,i)}</dd></div>)}</dl>{actions(i)}</article>)}</div>}
 {!view.result.rows.length&&<p className="empty-state hierarchy-hint">本層沒有符合條件的資料。</p>}
 {(!view.singlePageMode||view.pagination.totalPages>1)&&<nav className="runtime-pagination hierarchy-pagination" aria-label="本層分頁"><label className="runtime-page-size">每頁筆數<select aria-label="本層每頁筆數" value={view.pagination.pageSize} disabled={busy||view.pageSizeFixed===true} onChange={e=>{if(!view.pageSizeFixed)page({...view.controls,page:1,pageSize:Number(e.target.value)});}}>{pageSizeOptions(view.pagination.pageSize).map(n=><option key={n} value={n}>{n}</option>)}</select></label><span>共 {view.pagination.totalRows.toLocaleString()} 筆</span><div className="runtime-page-buttons"><button className="secondary-button" type="button" disabled={busy||view.pagination.page<=1} onClick={()=>page({...view.controls,page:view.pagination.page-1})}>上一頁</button><span>第 {view.pagination.page} / {view.pagination.totalPages} 頁</span><button className="secondary-button" type="button" disabled={busy||view.pagination.page>=view.pagination.totalPages} onClick={()=>page({...view.controls,page:view.pagination.page+1})}>下一頁</button></div></nav>}
 {view.pagination.capped&&<p className="runtime-pagination-note" role="status">已達 Dataset 筆數上限，並非來源全部資料。</p>}<p className="hierarchy-hint">每頁由伺服器取得並重新稽核；欄位搜尋／排序僅限允許原始顯示的欄位。</p></>}
 </section>;
}
export function QueryHierarchyLauncher({queryId,values,accessToken,onStart,pinSession,disabled=false,onLock,autoOpen=false,onAutoUnavailable,fontSize,onFontSizeChange,onContextExpired,refreshSeconds,refreshControl,fullscreenControl}:{queryId:number;values:Record<string,unknown>;accessToken:string|null;onStart:()=>void;pinSession?:PinContext;disabled?:boolean;onLock?:()=>void;autoOpen?:boolean;onAutoUnavailable?:()=>void}&FontPreference){
 const identityKey=pinSession?.sessionId??accessToken;
 const [available,setAvailable]=useState(false),[capabilityChecked,setCapabilityChecked]=useState(false),autoAttempt=useRef(false),[active,setActive]=useState<{values:Record<string,unknown>;token:string|null;queryId:number}|null>(null);
 useEffect(()=>{setAvailable(false);setCapabilityChecked(false);autoAttempt.current=false;setActive(null);const c=new AbortController();void apiRequest<{available:boolean}>(hierarchyPath(queryId,pinSession)+"/capabilities",{...pinOptions(pinSession),signal:c.signal},pinSession?null:accessToken,()=>!pinSession&&!c.signal.aborted).then(v=>{if(!c.signal.aborted){setAvailable(v.available===true);setCapabilityChecked(true);}}).catch(()=>{if(!c.signal.aborted)setCapabilityChecked(true);});
  const clear=()=>setActive(null);window.addEventListener("uqp-interactive-clear",clear);window.addEventListener("uqp-hierarchy-close",clear);return()=>{c.abort();window.removeEventListener("uqp-interactive-clear",clear);window.removeEventListener("uqp-hierarchy-close",clear);};
 },[queryId,accessToken,pinSession?.sessionId,pinSession?.csrfToken]);
 function start(){onStart();setActive({values:structuredClone(values),token:identityKey,queryId});}
 useEffect(()=>{
  if(!pinSession||!autoOpen||disabled||!capabilityChecked||autoAttempt.current||document.hidden)return;
  autoAttempt.current=true;
  if(available&&!active)start();else if(!available)onAutoUnavailable?.();
 },[autoOpen,disabled,capabilityChecked,available,active,pinSession?.sessionId]);
 return <>{available&&!active&&<div className="hierarchy-launcher"><button className="secondary-button" type="button" disabled={disabled} onClick={start}>開啟多層分頁查詢</button></div>}{active&&active.token===identityKey&&active.queryId===queryId&&<QueryHierarchyWorkspace rootQueryId={queryId} values={active.values} accessToken={accessToken} pinSession={pinSession} onLock={onLock} onExit={()=>setActive(null)} fontSize={fontSize} onFontSizeChange={onFontSizeChange} onContextExpired={onContextExpired} refreshSeconds={refreshSeconds} refreshControl={refreshControl} fullscreenControl={fullscreenControl}/>}</>;
}
