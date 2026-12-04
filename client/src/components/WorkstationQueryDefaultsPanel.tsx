import {useEffect,useRef,useState} from "react";
import {apiRequest} from "../api/client";
import {executionModes,queryExecutionLabels,type QueryExecutionMode} from "../security/workstationQueryExecution";
import {QueryFontSizeSelect,type QueryFontSize} from "../queryHierarchy/QueryHierarchyWorkspace";
import {pagePolicy,type DevicePagePolicy} from "../security/workstationPagePolicy";
import {refreshOptions,type DeviceRefresh,type RefreshSeconds} from "../security/workstationRefresh";
import type {DeviceFullscreen} from "../security/workstationFullscreen";
type Mode="PERSONAL_FIRST"|"DEVICE_FIRST"|"FIXED";
type Settings={available:boolean;device:{mode:Mode;queryId:number|null;revision:number;executionMode?:QueryExecutionMode;fontSize?:QueryFontSize;idleSeconds?:number|null;pagePolicy?:DevicePagePolicy;refreshPolicy?:DeviceRefresh;fullscreenPolicy?:DeviceFullscreen};queries:{id:number;code:string;name:string}[]};
export function WorkstationQueryDefaultsPanel({id,accessToken}:{id:number;accessToken:string|null}){
 const [data,setData]=useState<Settings|null>(null),[mode,setMode]=useState<Mode>("PERSONAL_FIRST"),[query,setQuery]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[executionMode,setExecutionMode]=useState<QueryExecutionMode>("MANUAL");
 const [fontSize,setFontSize]=useState<QueryFontSize>("medium");
 const [idleSeconds,setIdleSeconds]=useState("");
 const [pageMode,setPageMode]=useState<DevicePagePolicy["mode"]>("INHERIT"),[pageSize,setPageSize]=useState(20);
 const [refreshMode,setRefreshMode]=useState<DeviceRefresh["mode"]>("PERSONAL_FIRST"),[refreshSeconds,setRefreshSeconds]=useState<RefreshSeconds|null>(null);
 const [fullscreenMode,setFullscreenMode]=useState<DeviceFullscreen["mode"]>("PERSONAL_FIRST"),[fullscreenEnabled,setFullscreenEnabled]=useState<boolean|null>(null);
 const validFullscreen=fullscreenMode!=="FIXED"||fullscreenEnabled!==null;
 const validRefresh=refreshMode!=="FIXED"||refreshSeconds!==null;
 const validPageSize=pageMode==="INHERIT"||Number.isInteger(pageSize)&&pageSize>=1&&pageSize<=100;
 const validIdle=idleSeconds===""||(Number.isInteger(Number(idleSeconds))&&Number(idleSeconds)>=60&&Number(idleSeconds)<=900);
 const epoch=useRef(0);const url="/admin/shared-workstations/"+id+"/pin-query-default";
 useEffect(()=>{
  const seq=++epoch.current,controller=new AbortController();setData(null);setBusy(false);setMessage("");
  void apiRequest<Settings>(url,{signal:controller.signal},accessToken).then(next=>{
   if(seq!==epoch.current)return;setData(next);if(next.available){setMode(next.device.mode);setQuery(next.device.queryId===null?"":String(next.device.queryId));setExecutionMode(next.device.executionMode??"MANUAL");setFontSize(next.device.fontSize??"medium");setIdleSeconds(next.device.idleSeconds==null?"":String(next.device.idleSeconds));const policy=pagePolicy(next.device.pagePolicy);setPageMode(policy.mode);setPageSize(policy.pageSize??20);setRefreshMode(next.device.refreshPolicy?.mode??"PERSONAL_FIRST");setRefreshSeconds(next.device.refreshPolicy?.seconds??null);setFullscreenMode(next.device.fullscreenPolicy?.mode??"PERSONAL_FIRST");setFullscreenEnabled(next.device.fullscreenPolicy?.enabled??null);}
  }).catch(()=>{if(seq===epoch.current)setMessage("無法讀取裝置預設查詢。");});
  return()=>{epoch.current++;controller.abort();};
 },[url,accessToken]);
 async function save(){
  if(!data?.available||busy||!validIdle||!validPageSize||!validRefresh||!validFullscreen||(mode==="FIXED"&&!query))return;
  const idle=idleSeconds===""?null:Number(idleSeconds),idleChanged=idle!==(data.device.idleSeconds??null);
  const pagination:DevicePagePolicy=pageMode==="INHERIT"?{mode:pageMode,pageSize:null}:{mode:pageMode,pageSize};
  const policyChanged=JSON.stringify(pagination)!==JSON.stringify(pagePolicy(data.device.pagePolicy));
  const refreshPolicy:DeviceRefresh={mode:refreshMode,seconds:refreshSeconds};
  const refreshChanged=JSON.stringify(refreshPolicy)!==JSON.stringify(data.device.refreshPolicy??{mode:"PERSONAL_FIRST",seconds:null});
  const fullscreenPolicy:DeviceFullscreen={mode:fullscreenMode,enabled:fullscreenEnabled};
  const fullscreenChanged=JSON.stringify(fullscreenPolicy)!==JSON.stringify(data.device.fullscreenPolicy??{mode:"PERSONAL_FIRST",enabled:null});
  if((idleChanged||policyChanged||refreshChanged||fullscreenChanged)&&!window.confirm("調整閒置時間、分頁、刷新或全螢幕設定會鎖定此工作站的 PIN 登入，不會清除配對及 PIN。確定儲存？"))return;
  if(mode==="FIXED"&&!window.confirm("固定查詢後，此工作站將不能切換其他查詢；未授權人員仍無法查詢。確定儲存？"))return;
  const seq=epoch.current;setBusy(true);setMessage("");
  try{
   const response=await apiRequest<{device:Settings["device"]}>(url,{method:"PUT",body:JSON.stringify({mode,queryId:query?Number(query):null,executionMode:query?executionMode:"MANUAL",fontSize,idleSeconds:idle,pagePolicy:pagination,refreshPolicy,fullscreenPolicy,expectedRevision:data.device.revision})},accessToken);
   if(seq===epoch.current){setData(old=>old?{...old,device:response.device}:old);setMessage(idleChanged||policyChanged||refreshChanged||fullscreenChanged?"已儲存，此工作站舊 PIN Session 已撤銷；無須重新配對，重新登入套用。":"已儲存，無須重新配對；下次登入套用。");}
  }catch{if(seq===epoch.current)setMessage("儲存失敗，請重新選擇工作站並確認設定。");}
  finally{if(seq===epoch.current)setBusy(false);}
 }
 return <section className="workstation-pin-admin" aria-label="裝置預設查詢">
  <h3>裝置預設查詢</h3>
  {!data?.available?<p>{message||"尚未啟用預設查詢資料庫設定（931–933），或無設定權限。"}</p>:<>
   <label htmlFor={`station-default-query-${id}`}>裝置預設查詢</label><select id={`station-default-query-${id}`} value={query} disabled={busy} onChange={e=>{setQuery(e.target.value);if(!e.target.value)setExecutionMode("MANUAL");}}><option value="">不設定</option>{data.queries.map(q=><option key={q.id} value={q.id}>{q.name}（{q.code}）</option>)}</select>
   <label htmlFor={`station-default-mode-${id}`}>預設優先順序</label><select id={`station-default-mode-${id}`} value={mode} disabled={busy} onChange={e=>setMode(e.target.value as Mode)}>
    <option value="PERSONAL_FIRST">個人優先，無個人預設時使用裝置</option><option value="DEVICE_FIRST">裝置優先，無可用裝置預設時使用個人</option><option value="FIXED">固定裝置查詢，不允許切換</option>
   </select>
   <label htmlFor={`station-default-execution-${id}`}>裝置預設執行方式</label><select id={`station-default-execution-${id}`} value={executionMode} disabled={busy||!query} onChange={e=>setExecutionMode(e.target.value as QueryExecutionMode)}>{executionModes.map(value=><option key={value} value={value}>{queryExecutionLabels[value]}</option>)}</select>
   <QueryFontSizeSelect ariaLabel="裝置預設字體大小" value={fontSize} onChange={setFontSize}/>
   <p className="field-hint">裝置字體獨立於查詢設定。首次使用採裝置預設；瀏覽器記住上次選擇，管理者變更字體預設後下次登入套用新值。</p>
   <label htmlFor={`station-idle-seconds-${id}`}>裝置閒置鎖定（秒）</label><input id={`station-idle-seconds-${id}`} type="number" min={60} max={900} step={1} value={idleSeconds} placeholder="沿用全系統設定" disabled={busy} onChange={e=>setIdleSeconds(e.target.value)}/>
   <p className="field-hint">留白沿用 PIN 安全設定；可輸入 60～900 秒，仍受全系統登入總有效期限限制。</p>
   <label htmlFor={`station-page-mode-${id}`}>裝置分頁模式</label><select id={`station-page-mode-${id}`} value={pageMode} disabled={busy} onChange={e=>setPageMode(e.target.value as DevicePagePolicy["mode"])}><option value="INHERIT">沿用查詢原有分頁設定</option><option value="DEFAULT">裝置預設筆數（允許調整）</option><option value="FIXED">固定裝置筆數（不允許調整）</option></select>
   <label htmlFor={`station-page-size-${id}`}>裝置每頁顯示筆數</label><input id={`station-page-size-${id}`} type="number" min={1} max={100} step={1} value={Number.isNaN(pageSize)?"":pageSize} disabled={busy||pageMode==="INHERIT"} onChange={e=>setPageSize(e.target.valueAsNumber)}/>
   <p className="field-hint">適用一般執行查詢及多層各階層，範圍 1～100 筆；不改變 Dataset 最大查詢筆數。</p>
   <label htmlFor={`station-refresh-mode-${id}`}>刷新優先順序</label><select id={`station-refresh-mode-${id}`} value={refreshMode} disabled={busy} onChange={e=>{const mode=e.target.value as DeviceRefresh["mode"];setRefreshMode(mode);if(mode==="FIXED"&&refreshSeconds===null)setRefreshSeconds(0);}}><option value="PERSONAL_FIRST">使用者優先</option><option value="DEVICE_FIRST">裝置優先</option><option value="FIXED">固定裝置刷新頻率</option></select>
   <label htmlFor={`station-refresh-seconds-${id}`}>裝置刷新頻率</label><select id={`station-refresh-seconds-${id}`} disabled={busy} value={refreshSeconds===null?"inherit":String(refreshSeconds)} onChange={e=>setRefreshSeconds(e.target.value==="inherit"?null:Number(e.target.value) as RefreshSeconds)}>{refreshMode!=="FIXED"&&<option value="inherit">未指定（預設手動）</option>}{refreshOptions.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select>
   <p className="field-hint">刷新不延長閒置鎖定時間；固定模式仍可手動刷新。</p>
   <label htmlFor={`station-fullscreen-mode-${id}`}>全螢幕優先順序</label><select id={`station-fullscreen-mode-${id}`} value={fullscreenMode} disabled={busy} onChange={e=>{const mode=e.target.value as DeviceFullscreen["mode"];setFullscreenMode(mode);if(mode==="FIXED"&&fullscreenEnabled===null)setFullscreenEnabled(false);}}><option value="PERSONAL_FIRST">使用者優先</option><option value="DEVICE_FIRST">裝置優先</option><option value="FIXED">固定裝置顯示模式</option></select>
   <label htmlFor={`station-fullscreen-${id}`}>裝置預設顯示模式</label><select id={`station-fullscreen-${id}`} disabled={busy} value={fullscreenEnabled===null?"inherit":String(fullscreenEnabled)} onChange={e=>setFullscreenEnabled(e.target.value==="inherit"?null:e.target.value==="true")}>{fullscreenMode!=="FIXED"&&<option value="inherit">未指定（一般視窗）</option>}<option value="false">一般視窗</option><option value="true">全螢幕滿版</option></select>
   <p className="field-hint">登入後自動套用滿版，並在瀏覽器允許時自動進入原生全螢幕；若工具列仍顯示，請按瀏覽器全螢幕。Esc 可退出原生全螢幕。</p>
   <p className="field-hint">依上述優先順序選擇查詢及執行方式；登入後仍須通過 PIN 唯讀核准與帳號權限，缺少必要查詢條件時改為手動執行。</p>
   <button type="button" className="primary-button" disabled={busy||!validIdle||!validPageSize||!validRefresh||!validFullscreen||(mode==="FIXED"&&!query)} onClick={()=>void save()}>儲存裝置預設</button>
   <p role="status">{message}</p>
  </>}
 </section>;
}
