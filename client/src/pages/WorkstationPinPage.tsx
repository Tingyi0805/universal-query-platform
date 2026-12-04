import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { WorkstationIdentity } from "../security/workstationIdentity";
import { configuredPinLength } from "../security/pinPolicy";
import "./WorkstationPinPage.css";
import { useAuth } from "../auth/AuthContext";
import { QueryHierarchyLauncher, QueryFontSizeSelect, type QueryFontSize } from "../queryHierarchy/QueryHierarchyWorkspace";
import {executionModes,queryExecutionLabels,hasRequiredQueryValues,type QueryExecutionMode} from "../security/workstationQueryExecution";
import {pagePolicy,pageSizeOptions,type DevicePagePolicy} from "../security/workstationPagePolicy";
import {manualRefresh,type RefreshPreference,type RefreshSeconds} from "../security/workstationRefresh";
import {QueryRefreshSelect} from "../components/QueryRefreshSelect";
import {TouchQueryInput} from "../components/TouchQueryInput";
import {windowed,type FullscreenPreference} from "../security/workstationFullscreen";

type Session = { user: { id: number; username: string; displayName: string } | null; sessionId: string | null; csrfToken: string; idleSeconds: number };
type Roster={workstation:{code:string;name:string};pinLength:number;users:{username:string;displayName:string}[];page:number;hasNext:boolean};
type Query = { id: number; code: string; name: string };
type QueryDefaults={available:boolean;mode:"PERSONAL_FIRST"|"DEVICE_FIRST"|"FIXED";personalQueryId:number|null;defaultQueryId:number|null;personalExecutionMode?:QueryExecutionMode;defaultExecutionMode?:QueryExecutionMode;deviceFontSize?:QueryFontSize;devicePagePolicy?:DevicePagePolicy;refresh?:RefreshPreference;fullscreen?:FullscreenPreference};
type AutoIntent={sessionId:string;queryId:string;mode:"EXECUTE"|"HIERARCHY"};
const noDefaults:QueryDefaults={available:false,mode:"PERSONAL_FIRST",personalQueryId:null,defaultQueryId:null};
type Parameter = { name: string; label: string; dataType: string; isRequired: boolean; runtimeDefaultValue?: unknown; optionMode: string };
type Result = { columns: { name: string }[]; rows: Record<string, unknown>[]; truncated: boolean };
const base = "/workstations/current";

export function WorkstationPinPage() {
  const logout = useRef(useAuth().logout);
  const [session, setSession] = useState<Session | null>(null);
  const [username, setUsername] = useState(""), [pin, setPin] = useState(""), [credential, setCredential] = useState("");
  const [pairState,setPairState]=useState<"UNKNOWN"|"UNPAIRED"|"INVALID"|"PAIRED">("UNKNOWN");
  const [roster,setRoster]=useState<Roster|null>(null),[rosterSearch,setRosterSearch]=useState(""),[stationLabel,setStationLabel]=useState("");
  const rosterFence=useRef(new WorkstationIdentity()),bootEpoch=useRef(0);
  const [queries, setQueries] = useState<Query[]>([]), [queryId, setQueryId] = useState("");
  const [queryReady,setQueryReady]=useState(false);
  const [queryFontSize,setQueryFontSize]=useState<QueryFontSize>("medium");
  const fontPreference=useRef<{station:number;baseline:QueryFontSize;value:QueryFontSize}|null>(null);
  const validFont=(value:unknown):value is QueryFontSize=>value==="small"||value==="medium"||value==="large"||value==="extra-large";
  const fontKey=(station:number)=>"uqp.workstation.font."+station;
  function applyDeviceFont(station:unknown,baseline:unknown){
    const size=validFont(baseline)?baseline:"medium";
    if(typeof station!=="number"||!Number.isSafeInteger(station)||station<=0){fontPreference.current=null;setQueryFontSize(size);return;}
    let value=size;
    const previous=fontPreference.current;
    if(previous?.station===station&&previous.baseline===size)value=previous.value;
    try{
      const raw=localStorage.getItem(fontKey(station));
      if(raw!==null){
        const saved=JSON.parse(raw);
        if(saved?.baseline===size&&validFont(saved.value))value=saved.value;
        else {localStorage.removeItem(fontKey(station));value=size;}
      }
    }catch{/* Storage may be blocked; retain the in-memory display preference. */}
    fontPreference.current={station,baseline:size,value};setQueryFontSize(value);
  }
  function changeQueryFont(value:QueryFontSize){
    if(!current.current?.user||!validFont(value))return;
    setQueryFontSize(value);
    const preference=fontPreference.current;if(!preference)return;
    preference.value=value;
    try{localStorage.setItem(fontKey(preference.station),JSON.stringify({baseline:preference.baseline,value}));}catch{/* Cosmetic preference only. */}
  }
  const [defaults,setDefaults]=useState<QueryDefaults>(noDefaults),[savingDefault,setSavingDefault]=useState(false);
  const [personalMode,setPersonalMode]=useState<QueryExecutionMode>("MANUAL"),[autoIntent,setAutoIntent]=useState<AutoIntent|null>(null);
  const consumedAuto=useRef<string|null>(null);
  const [parameters, setParameters] = useState<Parameter[]>([]), [values, setValues] = useState<Record<string, string>>({});
  const [refreshSaving,setRefreshSaving]=useState(false),[updatedAt,setUpdatedAt]=useState<number|null>(null);
  const refreshPreference=defaults.refresh??manualRefresh;
  const fullscreenPreference=defaults.fullscreen??windowed;
  const [fullscreenSaving,setFullscreenSaving]=useState(false),[nativeFullscreen,setNativeFullscreen]=useState(false);
  const screenRoot=useRef<HTMLElement|null>(null),screenEpoch=useRef(0);
  const [resultPage,setResultPage]=useState(1),[resultPageSize,setResultPageSize]=useState(20);
  const [result, setResult] = useState<Result | null>(null), [message, setMessage] = useState("正在確認工作站…"), [busy, setBusy] = useState(false);
  const current = useRef<Session | null>(null), fence = useRef(new WorkstationIdentity()), alive = useRef(true), operation = useRef(false);
  const queryFence = useRef(new WorkstationIdentity()), selection = useRef(0);
  const pendingLock=useRef<Promise<void>|null>(null),needsRecovery=useRef(false),recovering=useRef(false);
  const lastActivity = useRef(Date.now()), lastTouch = useRef(0), channel = useRef<BroadcastChannel | null>(null);
  const updateSession = (value: Session | null) => { current.current = value; setSession(value); };
  function clear() {
    screenEpoch.current++;setFullscreenSaving(false);setNativeFullscreen(false);
    if(document.fullscreenElement===screenRoot.current&&document.fullscreenElement)void document.exitFullscreen().catch(()=>{});
    setResultPage(1);setResultPageSize(20);setUpdatedAt(null);setRefreshSaving(false);
    window.dispatchEvent(new Event("uqp-hierarchy-close"));
    bootEpoch.current++;rosterFence.current.clear();setRoster(null);setRosterSearch("");
    fence.current.clear(); queryFence.current.clear(); selection.current++; updateSession(null); setUsername(""); setPin(""); setCredential("");
    setAutoIntent(null);setPersonalMode("MANUAL");consumedAuto.current=null;
    setQueries([]); setDefaults(noDefaults);setSavingDefault(false);setQueryId(""); setQueryReady(false); setParameters([]); setValues({}); setResult(null); setMessage("");
  }
  const call = <T,>(path: string, method = "GET", body?: unknown, csrf = current.current?.csrfToken, keepalive = false) =>
    apiRequest<T>(base + path, { method, credentials: "same-origin", cache: "no-store", keepalive,
      headers: { ...(csrf ? { "x-workstation-csrf": csrf } : {}), ...(path === "/pair" ? { "x-workstation-pair": "1" } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, null, () => false);
  async function bootstrap(lockedOnly=false) {
    const seq=++bootEpoch.current;
    const state = await fence.current.run(signal => apiRequest<Session>(base + "/session", { signal, credentials: "same-origin" }, null, () => false)).catch((error:unknown)=>{
      const code=(error as {code?:string})?.code;
      if(alive.current&&seq===bootEpoch.current){setPairState(code==="PIN_CREDENTIAL_REQUIRED"?"UNPAIRED":code==="PIN_CREDENTIAL_INVALID"?"INVALID":"UNKNOWN");setStationLabel("");}
      throw error;
    });
    if(seq!==bootEpoch.current)return;
    setPairState("PAIRED");
    if(lockedOnly&&state.user){setMessage("工作站仍有其他登入狀態，請按重新確認工作站並鎖定後再登入。");return;}
    updateSession(state); lastActivity.current = Date.now();
    if (state.user) {setMessage("");await loadQueries();}
    else {await loadRoster("",1);if(seq===bootEpoch.current)setMessage("工作站已鎖定，請選擇帳號及輸入 PIN。");}
  }
  async function loadRoster(search:string,page:number){
    rosterFence.current.clear();setRoster(null);setUsername("");setPin("");
    const seq=bootEpoch.current;
    try{
      const data=await fence.current.run(()=>rosterFence.current.run(signal=>apiRequest<Roster>(base+"/roster?"+new URLSearchParams({search,page:String(page)}),{signal,credentials:"same-origin",cache:"no-store"},null,()=>false)));
      if(seq!==bootEpoch.current||current.current?.user)return;
      configuredPinLength(data.pinLength);
      if(!Array.isArray(data.users)||!data.workstation||typeof data.workstation.code!=="string"||typeof data.workstation.name!=="string")throw Error("ROSTER_INVALID");
      setRoster(data);setStationLabel(data.workstation.name+" · "+data.workstation.code);
    }catch(error){if(seq===bootEpoch.current&&!(error instanceof Error&&error.message==="WORKSTATION_IDENTITY_CHANGED"))setMessage("無法讀取工作站授權名單，請重新確認工作站。");throw error;}
  }
  async function loadQueries(autoStart=false) {
    const state=current.current;
    const data = await fence.current.run(signal => apiRequest<{ queries: Query[];defaults?:QueryDefaults;workstationId?:number }>(base + "/queries", { signal, credentials: "same-origin" }, null, () => false));
    if(!state?.user||current.current?.sessionId!==state.sessionId)return;
    setQueries(data.queries);
    const pref=data.defaults??noDefaults;const pagination=pagePolicy(pref.devicePagePolicy);setDefaults({...pref,devicePagePolicy:pagination});setResultPage(1);setResultPageSize(pagination.pageSize??20);applyDeviceFont(data.workstationId,pref.deviceFontSize);
    // The verified preference is independent of query selection. Browser native
    // fullscreen is best-effort only while the login gesture is still active.
    if(autoStart&&pref.fullscreen?.enabled&&navigator.userActivation?.isActive!==false)void enterNativeFullscreen(true);
    if(pref.defaultQueryId!==null&&data.queries.some(q=>q.id===pref.defaultQueryId)){
      setPersonalMode(pref.personalQueryId===pref.defaultQueryId?(pref.personalExecutionMode??"MANUAL"):"MANUAL");
      await selectQuery(String(pref.defaultQueryId),autoStart?(pref.defaultExecutionMode??"MANUAL"):"MANUAL");
    }
    else if(pref.mode==="FIXED")setMessage("裝置固定查詢目前不可使用，請聯繫管理者確認查詢授權。");
  }
  async function savePersonalDefault(id:number|null){
    if(!current.current?.user||!defaults.available||defaults.mode==="FIXED"||savingDefault)return;
    const sessionId=current.current.sessionId;
    setSavingDefault(true);
    try{
      const data=await fence.current.run(signal=>apiRequest<{personalQueryId:number|null;personalExecutionMode?:QueryExecutionMode}>(base+"/queries/default",{method:"PUT",signal,credentials:"same-origin",headers:{"x-workstation-csrf":current.current!.csrfToken},body:JSON.stringify({queryId:id,executionMode:id===null?"MANUAL":personalMode})},null,()=>false));
      if(current.current?.sessionId===sessionId){setDefaults(old=>({...old,personalQueryId:data.personalQueryId,personalExecutionMode:data.personalExecutionMode??"MANUAL"}));if(id===null)setPersonalMode("MANUAL");setMessage(id===null?"已取消個人預設查詢。":"已儲存個人預設查詢，下次登入時套用。");}
    }catch{if(current.current?.sessionId===sessionId)setMessage("無法儲存個人預設，請確認目前查詢授權。");}
    finally{if(current.current?.sessionId===sessionId)setSavingDefault(false);}
  }
  async function recoverLocked(notice?:string, explicit=false, forceLock=false) {
    if(!alive.current||document.hidden||pendingLock.current||recovering.current||(!explicit&&operation.current))return;
    recovering.current=true;needsRecovery.current=false;
    const seq=bootEpoch.current;
    try{
      if(forceLock){
        const live=await fence.current.run(signal=>apiRequest<Session>(base+"/session",{signal,credentials:"same-origin",cache:"no-store"},null,()=>false));
        if(live.user)await fence.current.run(()=>call("/lock","POST",{},live.csrfToken));
      }
      await bootstrap(true);
      if(notice&&bootEpoch.current===seq+1&&current.current&&!current.current.user)setMessage(notice);
    }catch{if(alive.current&&(bootEpoch.current===seq||bootEpoch.current===seq+1))setMessage("無法確認工作站，請檢查配對與服務設定後重新確認。");}
    finally{recovering.current=false;}
  }
  async function lock(silent = false) {
    if(pendingLock.current)return pendingLock.current;
    const previous = current.current;
    clear();needsRecovery.current=true;
    if(previous?.user)channel.current?.postMessage("clear");
    const work=(async()=>{
      try{if(previous?.csrfToken)await call("/lock","POST",{},previous.csrfToken,silent);}
      catch{if(alive.current)setMessage("已清除畫面；伺服器鎖定結果無法確認，請重新確認工作站。");}
    })();
    pendingLock.current=work;
    await work;
    if(pendingLock.current===work)pendingLock.current=null;
    if(!silent&&alive.current)await recoverLocked("工作站已鎖定。請重新登入或切換帳號。",true);
    else if(alive.current&&!document.hidden&&needsRecovery.current)void recoverLocked();
  }
  function hierarchyExpired(){
    const state=current.current;if(!state?.user)return;
    if(Date.now()-lastActivity.current>=state.idleSeconds*1000){void lock();return;}
    setMessage("多層查詢已到期，資料已清除；請重新開啟多層查詢。");
    void fence.current.run(signal=>apiRequest<Session>(base+"/session",{signal,credentials:"same-origin",cache:"no-store"},null,()=>false))
      .then(live=>{if(current.current?.sessionId===state.sessionId&&live.sessionId!==state.sessionId)void lock();})
      .catch(()=>{if(current.current?.sessionId===state.sessionId)void lock();});
  }
  useEffect(() => {
    alive.current = true;
    // Clear existing JWT views/contexts without ever exchanging PIN for a JWT.
    logout.current();
    void bootstrap().catch(() => { if (alive.current) setMessage("工作站尚未配對、服務未啟用或連線失敗。"); });
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("uqp-workstation-identity");
      channel.current.onmessage = () => { clear();needsRecovery.current=true;setMessage("工作站身分已變更，請重新確認。");void recoverLocked(); };
    }
    const hide = () => { void lock(true); };
    const visibility = () => { if (document.hidden) hide(); else if(needsRecovery.current)void recoverLocked(); };
    const resume=()=>{if(needsRecovery.current)void recoverLocked();};
    window.addEventListener("pageshow",resume);
    window.addEventListener("pagehide", hide); document.addEventListener("visibilitychange", visibility);
    window.addEventListener("uqp-interactive-clear", hide);
    const timer = window.setInterval(() => {
      const state = current.current;
      if (state?.user && Date.now() - lastActivity.current >= state.idleSeconds * 1000) { void lock(); return; }
      if(!state?.user&&needsRecovery.current&&!document.hidden){void recoverLocked();return;}
      // No activity touch: this poll only detects remote revocation/idle expiry.
      if (state?.user) void fence.current.run(signal => apiRequest<Session>(base + "/session", { signal, credentials: "same-origin" }, null, () => false))
        .then(live => { if (live.sessionId !== state.sessionId) { clear();needsRecovery.current=true;void recoverLocked("登入已失效，請重新登入。"); } })
        .catch(() => { if (current.current?.sessionId === state.sessionId) { clear();needsRecovery.current=true;void recoverLocked("無法確認登入狀態，已清除畫面。"); } });
    }, 5000);
    return () => {
      alive.current = false; window.clearInterval(timer); window.removeEventListener("pagehide", hide); document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("uqp-interactive-clear", hide);window.removeEventListener("pageshow",resume);
      void lock(true); channel.current?.close(); channel.current = null;
    };
  }, []);
  function activity() {
    const state = current.current;
    if (!state?.user) return;
    lastActivity.current = Date.now();
    if (Date.now() - lastTouch.current < 30000) return;
    lastTouch.current = Date.now();
    void fence.current.run(signal => apiRequest(base + "/activity", { method: "POST", signal, credentials: "same-origin",
      headers: { "x-workstation-csrf": state.csrfToken }, body: "{}" }, null, () => false))
      .catch(() => { if (current.current?.sessionId === state.sessionId) { clear();needsRecovery.current=true;void recoverLocked("登入已失效，請重新確認。"); } });
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (operation.current) return;
    if(credential && (pairState!=="UNPAIRED"&&pairState!=="INVALID"))return;
    if(!credential&&(!roster?.users.some(u=>u.username===username)||pin.length!==roster.pinLength||!current.current?.csrfToken))return;
    if(credential&&!window.confirm("確認在此核准裝置進行工作站配對？配對後一般使用者不能自行更換工作站。"))return;
    operation.current = true; setBusy(true); setMessage("");
    const submittedPin = pin, submittedUser = username, submittedCredential = credential, csrf = current.current?.csrfToken;
    clear(); channel.current?.postMessage("clear");
    try {
      if (submittedCredential) {
        await fence.current.run(() => call("/pair", "POST", { credential: submittedCredential }, undefined));
        await bootstrap();
      } else {
        const state = await fence.current.run(() => call<Session>("/login", "POST", { username: submittedUser, pin: submittedPin }, csrf));
        updateSession(state); lastActivity.current = Date.now(); await loadQueries(true);
      }
    } catch {
      if (alive.current) { clear();needsRecovery.current=true;setMessage("無法登入或配對。請重新選擇帳號後再試；不會自動重送。");await recoverLocked("無法登入或配對。請重新選擇帳號後再試；不會自動重送。",true); }
    } finally { operation.current = false; if (alive.current) {setBusy(false);if(needsRecovery.current)void recoverLocked();} }
  }
  async function saveFullscreen(enabled:boolean|null){
    const state=current.current;if(!state?.user||fullscreenSaving||fullscreenPreference.fixed||!defaults.available)return;
    setFullscreenSaving(true);
    try{const data=await fence.current.run(signal=>apiRequest<{fullscreen:FullscreenPreference}>(base+"/queries/fullscreen",{method:"PUT",signal,credentials:"same-origin",headers:{"x-workstation-csrf":state.csrfToken},body:JSON.stringify({enabled})},null,()=>false));
      if(current.current?.sessionId===state.sessionId)setDefaults(old=>({...old,fullscreen:data.fullscreen}));
    }catch{if(current.current?.sessionId===state.sessionId)setMessage("無法儲存顯示設定，請確認目前登入狀態。");}
    finally{if(current.current?.sessionId===state.sessionId)setFullscreenSaving(false);}
  }
  async function enterNativeFullscreen(automatic=false){
    const root=screenRoot.current,seq=screenEpoch.current,sessionId=current.current?.sessionId;
    if(!root||!current.current?.user||!sessionId||document.fullscreenElement===root)return;
    try{
      if(!root.requestFullscreen)throw Error("FULLSCREEN_UNSUPPORTED");
      await root.requestFullscreen();
      if(seq!==screenEpoch.current||current.current?.sessionId!==sessionId){if(document.fullscreenElement===root)await document.exitFullscreen();return;}
    }catch{if(!automatic&&seq===screenEpoch.current&&current.current?.sessionId===sessionId)setMessage("此瀏覽器無法進入原生全螢幕，仍可使用滿版顯示設定。");}
  }
  async function toggleNativeFullscreen(){
    if(!current.current?.user)return;
    if(screenRoot.current&&document.fullscreenElement===screenRoot.current){await document.exitFullscreen().catch(()=>{});return;}
    await enterNativeFullscreen();
  }
  useEffect(()=>{
    const changed=()=>setNativeFullscreen(document.fullscreenElement!==null&&document.fullscreenElement===screenRoot.current);
    document.addEventListener("fullscreenchange",changed);
    return()=>{document.removeEventListener("fullscreenchange",changed);};
  },[]);
  const fullscreenControl=<div className="workstation-fullscreen-controls"><label>顯示模式<select aria-label="個人預設顯示模式" value={fullscreenPreference.fixed?String(fullscreenPreference.enabled):fullscreenPreference.personal===null?"inherit":String(fullscreenPreference.personal)} disabled={fullscreenSaving||fullscreenPreference.fixed||!defaults.available} onChange={e=>void saveFullscreen(e.target.value==="inherit"?null:e.target.value==="true")}>{!fullscreenPreference.fixed&&<option value="inherit">沿用裝置設定</option>}<option value="false">一般視窗</option><option value="true">全螢幕滿版</option></select></label><button className="secondary-button" type="button" onClick={()=>void toggleNativeFullscreen()}>{nativeFullscreen?"退出全螢幕":"瀏覽器全螢幕"}</button><span className="workstation-fullscreen-status" role="status" aria-label="目前顯示模式">{nativeFullscreen?"目前：瀏覽器全螢幕":fullscreenPreference.enabled?"目前：全螢幕滿版（瀏覽器工具列若仍顯示，請點選瀏覽器全螢幕）":"目前：一般視窗"}</span></div>;
  async function saveRefresh(seconds:RefreshSeconds|null){
    const state=current.current;if(!state?.user||refreshSaving||refreshPreference.fixed||!defaults.available)return;
    setRefreshSaving(true);
    try{const data=await fence.current.run(signal=>apiRequest<{refresh:RefreshPreference}>(base+"/queries/refresh",{method:"PUT",signal,credentials:"same-origin",headers:{"x-workstation-csrf":state.csrfToken},body:JSON.stringify({seconds})},null,()=>false));
      if(current.current?.sessionId===state.sessionId)setDefaults(old=>({...old,refresh:data.refresh}));
    }catch{if(current.current?.sessionId===state.sessionId)setMessage("無法儲存刷新設定，請確認目前登入狀態。");}
    finally{if(current.current?.sessionId===state.sessionId)setRefreshSaving(false);}
  }
  async function selectQuery(id: string,mode:QueryExecutionMode="MANUAL") {
    setUpdatedAt(null);
    setAutoIntent(null);
    window.dispatchEvent(new Event("uqp-hierarchy-close"));
    queryFence.current.clear(); const selected = ++selection.current; setQueryId(id); setQueryReady(false); setParameters([]); setValues({}); setResult(null); setMessage("");
    const state=current.current;
    if (!id||!state?.user||!state.sessionId) return;
    try {
      const data = await fence.current.run(() => queryFence.current.run(signal => apiRequest<{ parameters: Parameter[] }>(`${base}/queries/${id}`, { signal, credentials: "same-origin" }, null, () => false)));
      if(selected!==selection.current||current.current?.sessionId!==state.sessionId)return;
      const nextValues=Object.fromEntries(data.parameters.map(p => [p.name, String(p.runtimeDefaultValue ?? "")]));
      setParameters(data.parameters);setValues(nextValues);setQueryReady(true);
      if(mode==="EXECUTE"||mode==="HIERARCHY"){
        if(hasRequiredQueryValues(data.parameters,nextValues))setAutoIntent({sessionId:state.sessionId,queryId:id,mode});
        else setMessage("請先輸入必要或有效的查詢條件，再手動執行查詢。");
      }
    } catch { if (selected === selection.current && current.current?.user) setMessage("無法讀取查詢設定，請重新選取。"); }
  }
  async function execute(event?: FormEvent,refresh=false) {
    event?.preventDefault(); if (operation.current || !current.current?.user || !queryReady || document.hidden) return;
    setAutoIntent(null);
    window.dispatchEvent(new Event("uqp-hierarchy-close"));
    operation.current = true; setBusy(true); if(!refresh)setResultPage(1);setUpdatedAt(null);setResult(null);setMessage("");
    const state = current.current,selected=selection.current;
    try {
      const data = await fence.current.run(signal => apiRequest<{ result: Result }>(`${base}/queries/${queryId}/execute`, {
        method: "POST", signal, credentials: "same-origin", headers: { "x-workstation-csrf": state.csrfToken }, body: JSON.stringify({ values }),
      }, null, () => false));
      if(current.current?.sessionId===state.sessionId&&selected===selection.current){setResult(data.result);setUpdatedAt(Date.now());}
    } catch { if (current.current?.sessionId === state.sessionId) setMessage("查詢未完成或授權已變更，沒有保留舊結果。"); }
    finally { operation.current = false; if (alive.current) setBusy(false); }
  }
  const canAuto=!!autoIntent&&!!session?.user&&session.sessionId===autoIntent.sessionId&&queryId===autoIntent.queryId&&queryReady&&!busy&&!document.hidden;
  useEffect(()=>{
    if(!canAuto||autoIntent?.mode!=="EXECUTE"||operation.current||current.current?.sessionId!==autoIntent.sessionId||consumedAuto.current===autoIntent.sessionId)return;
    consumedAuto.current=autoIntent.sessionId;
    setAutoIntent(null);void execute();
  },[canAuto,autoIntent]);
  useEffect(()=>{
    if(!result||!session?.user||busy||refreshSaving||refreshPreference.seconds<=0||!updatedAt)return;
    const id=window.setTimeout(()=>{if(!document.hidden&&!operation.current&&current.current?.sessionId===session.sessionId&&Date.now()-lastActivity.current<session.idleSeconds*1000)void execute(undefined,true);},refreshPreference.seconds*1000);
    return()=>window.clearTimeout(id);
  },[result,session?.sessionId,busy,refreshSaving,refreshPreference.seconds,updatedAt,queryId,values]);
  const fixedPageSize=defaults.devicePagePolicy?.mode==="FIXED";
  const visiblePageSize=fixedPageSize?defaults.devicePagePolicy!.pageSize!:resultPageSize;
  const totalResultPages=Math.max(1,Math.ceil((result?.rows.length??0)/visiblePageSize));
  const shownResultPage=Math.min(resultPage,totalResultPages);
  return <main ref={screenRoot} className={`page-shell workstation-pin${session?.user&&fullscreenPreference.enabled?" workstation-pin-expanded":""}`} data-font-size={session?.user?queryFontSize:undefined} onPointerDown={activity} onKeyDown={activity}>
    <h1>PIN 共用工作站</h1>
    {stationLabel&&<p className="workstation-label">{stationLabel}</p>}
    <p className="workstation-pair-state">{pairState==="PAIRED"?"裝置已配對 · 配對設定已鎖定":pairState==="INVALID"?"原配對已失效，請聯繫管理者取得新憑證。":pairState==="UNPAIRED"?"此瀏覽器尚未配對":"尚未確認配對狀態"}</p>
    <p role="status">{message}</p>
    {session?.user ? <>
      <header><strong>目前使用者：{session.user.displayName}</strong><button type="button" onClick={() => { void lock(); }}>鎖定／切換使用者</button></header>
      <p>只提供已授權的非敏感唯讀查詢；閒置後自動鎖定。</p>
      {fullscreenControl}
      <label htmlFor="workstation-query">查詢</label><select id="workstation-query" value={queryId} disabled={busy||defaults.mode==="FIXED"} onChange={event => { const id=event.target.value;setPersonalMode(Number(id)===defaults.personalQueryId?(defaults.personalExecutionMode??"MANUAL"):"MANUAL");void selectQuery(id); }}><option value="">請選擇</option>{queries.map(q => <option key={q.id} value={q.id}>{q.name}</option>)}</select>
      {defaults.available&&<div className="touch-actions">
        {defaults.mode==="FIXED"?<p>此工作站由管理者固定預設查詢。</p>:<>
          <label>個人預設執行方式<select value={personalMode} disabled={busy||savingDefault||!queryId} onChange={e=>setPersonalMode(e.target.value as QueryExecutionMode)}>{executionModes.map(mode=><option key={mode} value={mode}>{queryExecutionLabels[mode]}</option>)}</select></label>
          <button type="button" className="secondary-button" disabled={busy||savingDefault||!queryId||(Number(queryId)===defaults.personalQueryId&&personalMode===(defaults.personalExecutionMode??"MANUAL"))} onClick={()=>void savePersonalDefault(Number(queryId))}>{Number(queryId)===defaults.personalQueryId&&personalMode===(defaults.personalExecutionMode??"MANUAL")?"已設為個人預設":"設為個人預設"}</button>
          <button type="button" className="secondary-button" disabled={busy||savingDefault||defaults.personalQueryId===null} onClick={()=>void savePersonalDefault(null)}>取消個人預設</button>
          <span>個人預設：{queries.find(q=>q.id===defaults.personalQueryId)?.name??"未設定或目前不可使用"}{defaults.personalQueryId!==null?`／${queryExecutionLabels[defaults.personalExecutionMode??"MANUAL"]}`:""}</span>
        </>}
      </div>}
      {queryId && <div className="workstation-query-toolbar"><QueryFontSizeSelect ariaLabel="一般查詢字體大小" value={queryFontSize} onChange={changeQueryFont}/>{defaults.available&&<QueryRefreshSelect preference={refreshPreference} disabled={busy||refreshSaving} onChange={seconds=>void saveRefresh(seconds)}/>}</div>}
      {queryId && <form className="workstation-query-form" onSubmit={execute}>{parameters.map(p => <TouchQueryInput key={`${session.sessionId}:${queryId}:${p.name}`} label={p.label || p.name} value={values[p.name] ?? ""} required={p.isRequired} disabled={busy} kind={p.dataType === "DATE" ? "date" : p.dataType === "DATETIME" ? "datetime" : p.dataType === "NUMBER" ? "number" : "text"} onChange={value => {setAutoIntent(null);setResult(null);setUpdatedAt(null);setValues(old => ({ ...old, [p.name]: value }));}} />)}<button disabled={busy||!queryReady} type="submit">{busy ? "查詢中…" : "執行查詢"}</button></form>}
      {queryId && queryReady && session.sessionId && <QueryHierarchyLauncher key={`${session.sessionId}:${queryId}`} queryId={Number(queryId)} values={values} accessToken={null} pinSession={{sessionId:session.sessionId,csrfToken:session.csrfToken}} fontSize={queryFontSize} onFontSizeChange={changeQueryFont} disabled={busy} autoOpen={canAuto&&autoIntent?.mode==="HIERARCHY"} onAutoUnavailable={()=>{setAutoIntent(null);setMessage("預設多層分頁查詢目前不可使用，請選擇其他已授權的查詢或手動執行。");}} onLock={()=>void lock()} onContextExpired={hierarchyExpired} fullscreenControl={<button className="secondary-button" type="button" onClick={()=>void toggleNativeFullscreen()}>{nativeFullscreen?"退出全螢幕":"瀏覽器全螢幕"}</button>} refreshSeconds={refreshPreference.seconds} refreshControl={defaults.available?<QueryRefreshSelect ariaLabel="多層查詢刷新頻率" preference={refreshPreference} disabled={refreshSaving} onChange={seconds=>void saveRefresh(seconds)}/>:undefined} onStart={()=>{setAutoIntent(null);setResult(null);setUpdatedAt(null);setMessage("");}}/>}
      {result && <div className="workstation-results"><nav className="workstation-result-pagination" aria-label="一般查詢分頁"><button type="button" className="secondary-button" disabled={busy} onClick={()=>void execute(undefined,true)}>重新整理</button>{updatedAt!==null&&<span>最後更新時間：{new Date(updatedAt).toLocaleTimeString("zh-TW")}</span>}<label>每頁筆數<select aria-label="一般查詢每頁筆數" value={visiblePageSize} disabled={fixedPageSize} onChange={e=>{if(!fixedPageSize){setResultPageSize(Number(e.target.value));setResultPage(1);}}}>{pageSizeOptions(visiblePageSize).map(n=><option key={n} value={n}>{n}</option>)}</select></label><span>共 {result.rows.length.toLocaleString()} 筆{result.truncated?"（已達查詢上限）":""}</span><button type="button" className="secondary-button" disabled={shownResultPage<=1} onClick={()=>setResultPage(shownResultPage-1)}>上一頁</button><span>第 {shownResultPage} / {totalResultPages} 頁</span><button type="button" className="secondary-button" disabled={shownResultPage>=totalResultPages} onClick={()=>setResultPage(shownResultPage+1)}>下一頁</button></nav><table><thead><tr>{result.columns.map(c => <th key={c.name}>{c.name}</th>)}</tr></thead><tbody>{result.rows.slice((shownResultPage-1)*visiblePageSize,shownResultPage*visiblePageSize).map((row, i) => <tr key={i}>{result.columns.map(c => <td key={c.name}>{row[c.name] == null ? "" : String(row[c.name])}</td>)}</tr>)}</tbody></table>{result.truncated && <p>結果已截斷，請縮小查詢範圍。</p>}</div>}
    </> : <>
      {session?.csrfToken&&<section className="workstation-roster" aria-label="選擇登入人員"><h2>選擇登入人員</h2><form className="workstation-roster-search" onSubmit={e=>{e.preventDefault();void loadRoster(rosterSearch,1).catch(()=>{});}}><TouchQueryInput label="搜尋員工" value={rosterSearch} maxLength={80} onChange={setRosterSearch} disabled={busy}/><button className="secondary-button" type="submit" disabled={busy}>搜尋</button></form>{roster&&<><div className="workstation-roster-grid">{roster.users.map(u=><button className="secondary-button" type="button" key={u.username} aria-pressed={username===u.username} disabled={busy} onClick={()=>{setUsername(u.username);setPin("");}}>{u.displayName}</button>)}</div>{!roster.users.length&&<p>沒有可使用 PIN 的授權人員；請確認個人 PIN 及工作站授權。</p>}<nav className="touch-actions" aria-label="員工名單分頁"><button className="secondary-button" disabled={busy||roster.page<=1} onClick={()=>void loadRoster(rosterSearch,roster.page-1).catch(()=>{})}>上一頁</button><span>第 {roster.page} 頁</span><button className="secondary-button" disabled={busy||!roster.hasNext} onClick={()=>void loadRoster(rosterSearch,roster.page+1).catch(()=>{})}>下一頁</button></nav></>}</section>}
      <form onSubmit={submit} autoComplete="off"><label>已選擇帳號<input aria-label="帳號" autoComplete="off" readOnly value={roster?.users.find(u=>u.username===username)?.displayName??""} /></label>
        <label>PIN<input type="password" inputMode="numeric" pattern="[0-9]{4,12}" minLength={4} maxLength={roster?.pinLength??12} autoComplete="off" value={pin} disabled={busy||!username||!roster} onChange={e => setPin(e.target.value.replace(/\D/g, "").slice(0,roster?.pinLength??12))} /></label>
        <div className="workstation-pin-pad" aria-label="觸控數字鍵盤">{["1","2","3","4","5","6","7","8","9","清除","0","⌫"].map(key=><button className="secondary-button" type="button" key={key} disabled={busy||!session?.csrfToken||!roster||!username} aria-label={key==="⌫"?"刪除一位":key} onClick={()=>setPin(old=>key==="清除"?"":key==="⌫"?old.slice(0,-1):(old+key).slice(0,roster?.pinLength??12))}>{key}</button>)}</div>
        <button className="primary-button" disabled={busy || !session?.csrfToken || !roster || !username || pin.length!==roster.pinLength || !/^\d{4,12}$/.test(pin)} type="submit">{busy ? "處理中…" : "登入"}</button></form>
      <button type="button" disabled={busy} onClick={() => { clear();needsRecovery.current=true;void recoverLocked(undefined,true,true); }}>重新確認工作站</button>
      {(pairState==="UNPAIRED"||pairState==="INVALID")&&<details><summary>配對此瀏覽器（管理者設定）</summary><p>使用管理員核發的有效工作站憑證。已配對時不提供更換操作。</p><form onSubmit={submit}><label>工作站憑證<input type="password" autoComplete="off" value={credential} disabled={busy} onChange={e => setCredential(e.target.value)} /></label><button className="primary-button" type="submit" disabled={busy || !credential}>配對</button></form></details>}
    </>}
  </main>;
}
