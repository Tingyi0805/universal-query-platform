import { configuredPinLength } from "../security/pinPolicy";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import "./AdminUsersPage.css";
import "./WorkstationManagement.css";

type SessionPolicy={idleSeconds:number;absoluteSeconds:number};
function validSessionPolicy(p:SessionPolicy){return Number.isInteger(p.idleSeconds)&&p.idleSeconds>=60&&p.idleSeconds<=900&&Number.isInteger(p.absoluteSeconds)&&p.absoluteSeconds>=300&&p.absoluteSeconds<=28800&&p.absoluteSeconds>=p.idleSeconds;}
export function QuickPinPolicyPanel() {
  const { accessToken } = useAuth();
  const identity=useRef(0);
  const [length, setLength] = useState(6);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sessionPolicy,setSessionPolicy]=useState<SessionPolicy|null>(null),[expectedSessionPolicy,setExpectedSessionPolicy]=useState<SessionPolicy|null>(null);
  const [sessionBusy,setSessionBusy]=useState(false),[sessionMessage,setSessionMessage]=useState("");
  useEffect(()=>{let alive=true;setSessionPolicy(null);setExpectedSessionPolicy(null);setSessionMessage("");setSessionBusy(false);
   void apiRequest<SessionPolicy>("/admin/pin-session-policy",{},accessToken,()=>alive).then(p=>{if(!validSessionPolicy(p))throw Error("invalid policy");if(alive){setSessionPolicy(p);setExpectedSessionPolicy(p);}}).catch(()=>{if(alive)setSessionMessage("無法確認 Session 時間設定，禁止修改。");});return()=>{alive=false;};
  },[accessToken]);

  useEffect(() => {
    const epoch=++identity.current;setLoading(true);setReadFailed(false);setError("");setNotice("");
    apiRequest<{ pinLength: number }>("/admin/quick-pin-policy", {}, accessToken,()=>identity.current===epoch)
      .then((result) => {if(identity.current===epoch)setLength(configuredPinLength(result.pinLength));})
      .catch(()=>{if(identity.current===epoch){setReadFailed(true);setError("讀取 PIN 政策失敗或內容無效，禁止修改。");}})
      .finally(() => {if(identity.current===epoch)setLoading(false);});
    return()=>{++identity.current;};
  }, [accessToken]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if(loading||readFailed||saving)return;
    const epoch=identity.current;
    if (!window.confirm("修改 PIN 長度會停用所有已註冊的 PIN，員工須重新設定。確定繼續？")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await apiRequest("/admin/quick-pin-policy", { method: "PUT", body: JSON.stringify({ pinLength: configuredPinLength(length) }) }, accessToken,()=>identity.current===epoch);
      if(identity.current!==epoch)return;
      setNotice("PIN 長度政策已更新。已註冊的 PIN 需重新設定。");
    } catch (err) {
      if(identity.current===epoch)setError("政策更新未完成，請重新載入確認；不會自動重送。");
    } finally { setSaving(false); }
  }

  async function saveSession(event:FormEvent){event.preventDefault();if(!sessionPolicy||!expectedSessionPolicy||!validSessionPolicy(sessionPolicy)||sessionBusy)return;
   if(!window.confirm("Session 時間異動會鎖定所有已登入的 PIN 工作站，但不會清除個人 PIN。確定儲存？"))return;
   const epoch=identity.current;setSessionBusy(true);setSessionMessage("");try{const result=await apiRequest<{changed:boolean}>("/admin/pin-session-policy",{method:"PUT",body:JSON.stringify({policy:sessionPolicy,expected:expectedSessionPolicy})},accessToken,()=>epoch===identity.current);if(epoch===identity.current){setExpectedSessionPolicy(sessionPolicy);setSessionMessage(result.changed?"已儲存，舊 PIN Session 已撤銷。":"設定無異動。");}}catch{if(epoch===identity.current){setExpectedSessionPolicy(null);setSessionMessage("儲存未確認，請重新載入。");}}finally{if(epoch===identity.current)setSessionBusy(false);}
  }
  return <section className="pin-panel" aria-label="PIN 安全設定">
    <div className="page-toolbar"><div><p className="eyebrow">Security</p><h2>PIN 安全設定</h2><p className="subtitle">設定全系統的個人 PIN 位數及共用工作站 Session 時間。</p></div></div>
    {error && <section className="form-error" role="alert">{error}</section>}
    {notice && <section className="notice" role="status">{notice}</section>}
    <section className="admin-section">
      {loading ? <p>載入中…</p> : readFailed ? <p>政策讀取失敗，請重新載入頁面後再修改。</p> : <form className="admin-form" onSubmit={save}>
        <label>PIN 長度
          <select value={length} onChange={e => setLength(Number(e.target.value))}>
            {Array.from({ length: 9 }, (_, i) => i + 4).map(n => <option key={n} value={n}>{n} 位數</option>)}
          </select>
        </label>
        <p>建議至少 6 位數；4～5 位數安全性較低。修改長度會使現有 PIN 失效；員工必須使用正式密碼重新註冊。PIN 快速登入須由管理者逐一核准工作站。</p>
        <button className="primary-button" type="submit" disabled={saving}>{saving ? "儲存中…" : "儲存 PIN 長度"}</button>
      </form>}
    </section>
    <section className="admin-section" aria-label="PIN Session 時間設定">
      <h3>共用工作站 Session 時間</h3>
      <p>全系統適用；實際操作僅延長閒置期限，不延長總有效期限。</p>
      {sessionMessage&&<p role="status">{sessionMessage}</p>}
      {sessionPolicy&&<form className="admin-form" onSubmit={saveSession}>
        <label>閒置自動鎖定（秒）<input type="number" min={60} max={900} step={1} value={sessionPolicy.idleSeconds} onChange={e=>setSessionPolicy(p=>p&&({...p,idleSeconds:e.target.valueAsNumber}))}/></label>
        <label>登入總有效期限（秒）<input type="number" min={300} max={28800} step={1} value={sessionPolicy.absoluteSeconds} onChange={e=>setSessionPolicy(p=>p&&({...p,absoluteSeconds:e.target.valueAsNumber}))}/></label>
        <p>閒置 1～15 分鐘，總有效期限 5 分鐘～8 小時；異動僅撤銷 Session，不需重設 PIN。</p>
        <button className="primary-button" type="submit" disabled={sessionBusy||!expectedSessionPolicy||!validSessionPolicy(sessionPolicy)}>儲存 Session 時間</button>
      </form>}
    </section>
  </section>;
}
