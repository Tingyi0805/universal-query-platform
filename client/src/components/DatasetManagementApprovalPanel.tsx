import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";

type ApprovalStatus = {
  usage: { active: boolean; definitionVersion: string };
  playback?: { status: "APPROVED" | "UNAPPROVED" | "STALE" | "BLOCKED"; permittedColumns: number; message: string; managerReview?: {fingerprint:string;columns:string[];decisionId:string|null;status:"APPROVED"|"UNAPPROVED"|"STALE"} };
  previewSafety?: {
    status: "BLOCKED" | "POLICY_CONFIRMED" | "MANAGER_APPROVED";
    code: string;
    message: string;
  };
};

// Web Crypto getRandomValues also works on ordinary HTTP intranet origins.
function approvalRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

export function DatasetManagementApprovalPanel({
  datasetId, revision, canSubmit, onUpdated,
}: {
  datasetId: number; revision: number; canSubmit: boolean; onUpdated: () => Promise<void>;
}) {
  const { accessToken, hasPermission } = useAuth();
  const admin = hasPermission("MANAGE_USERS") && hasPermission("DESIGN_QUERY");
  const [status, setStatus] = useState<ApprovalStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reviewed, setReviewed] = useState<string|null>(null);
  const reload = useCallback(async () => {
    if (!admin) return;
    setBusy(true);setReviewed(null);
    try {
      const result = await apiRequest<ApprovalStatus>(
        "/datasets/" + datasetId + "/management-approval", {}, accessToken
      );
      setStatus(result);
    } catch (e) {
      setStatus(null);
      setMessage(e instanceof Error ? e.message : "無法載入核准狀態。");
    } finally {
      setBusy(false);
    }
  }, [admin, datasetId, accessToken]);

  useEffect(() => {
    setStatus(null);
    setMessage("");
    void reload();
  }, [reload, revision]);

  async function setUsage(approve: boolean, renew = false) {
    if (!admin || !status || !canSubmit || busy) return;
    const prompt = renew ? "確認重新核准目前 SQL 與資料來源版本？相關已發佈 Query 將退回草稿，需重新發佈；不會自動開放公共播放。" : approve
      ? "確認核准此 Dataset 使用？新建 Dataset 的管理者預覽將顯示 SQL 原始輸出，請先確認 SQL 僅回傳必要資料。核准不會自動發佈 Query 或開放公共播放。"
      : "確認停止此 Dataset 的查詢使用？相關 Query 將取消發佈。";
    if (!window.confirm(prompt)) return;
    setBusy(true);
    setMessage("");
    try {
      await apiRequest(
        "/datasets/" + datasetId + "/management-approval/usage",
        { method: "PUT", body: JSON.stringify({
          approve, expectedVersion: status.usage.definitionVersion, ...(renew ? { renew: true } : {}),
        }) },
        accessToken,
      );
      setMessage(approve
        ? "已核准並啟用；請確認下方預覽狀態。"
        : "已停止使用，並取消相關 Query 發佈。");
      await onUpdated();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "核准未完成，資料維持原狀。");
    } finally {
      setBusy(false);
      void reload();
    }
  }

  async function setPlayback(approve: boolean) {
    if (!admin || !hasPermission("EXECUTE_QUERY") || !status?.usage.active || !canSubmit || busy ||
        status.playback?.status === "BLOCKED" || !status.playback) return;
    const review=status.playback.managerReview;
    if(approve&&review&&reviewed!==review.fingerprint)return;
    if (!window.confirm(approve
      ? review ? "確認目前 SQL 在所有允許的查詢條件下，輸出內容均不含可識別個人資料、敏感或其他不得公開的資訊，適合公共播放？" : "確認核准此 Dataset 公共播放？公開內容仍依系統現有資料保護政策處理。"
      : "確認撤銷此 Dataset 公共播放授權？")) return;
    setBusy(true);
    setMessage("");
    try {
      await apiRequest("/datasets/" + datasetId + "/management-approval/"+(review?"manager-public-playback":"playback"),
        { method: "PUT", body: JSON.stringify(review?{approve,confirmedNonIdentifying:approve,expectedFingerprint:review.fingerprint,expectedDecisionId:review.decisionId,requestId:approvalRequestId()}:{approve,requestId:approvalRequestId()}) }, accessToken);
      setMessage(approve ? "已核准公共播放。" : "已撤銷公共播放授權。");
      await onUpdated();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "播放授權未完成。");
    } finally {
      setBusy(false);
      void reload();
    }
  }

  return <section className="preview-panel" aria-label="Dataset 使用核准">
    <h2>Dataset 使用核准</h2>
    <p>新增或涉及資料範圍的異動會停用；管理者核准使用即啟用。已核准的內部 Dataset 若只修改名稱、說明、逾時秒數或減少最大筆數，可保留原核准及發佈；其他異動仍須重新核准。敏感欄位遮蔽、患者揭露稽核與 Dashboard 裝置權限由系統依現有安全規則檢查，不需要逐欄選擇顯示方式。</p>
    {!admin
      ? <p role="status">核准與撤銷由系統管理者處理。</p>
      : !status
      ? <p role="status">{busy ? "讀取核准狀態中…" : "核准狀態未就緒，請重新載入。"}</p>
      : <>
        <div className="dataset-management-approval-row">
          <div>
            <strong>允許使用</strong>
            <p>狀態：{status.usage.active ? (status.previewSafety?.code === "POLICY_UNCONFIRMED" ? "已啟用，預覽需重新核准" : "已啟用") : "已停用（待管理者核准）"}</p>
          </div>
          <button className={status.usage.active ? "secondary-button" : "primary-button"} type="button" disabled={busy || !canSubmit}
            onClick={() => void setUsage(!status.usage.active)}>
            {status.usage.active ? "停止使用" : "核准使用（啟用）"}
          </button>
          {status.usage.active && status.previewSafety?.code === "POLICY_UNCONFIRMED" && hasPermission("EXECUTE_QUERY") &&
            <button className="secondary-button" type="button" disabled={busy || !canSubmit} onClick={() => void setUsage(true, true)}>重新核准使用</button>}
        </div>
        <div className="dataset-management-approval-row" role="group" aria-label="公共播放核准">
          <div>
            <strong>允許公共播放</strong>
            <p>狀態：{status.playback?.status === "APPROVED" ? "已核准" :
              status.playback?.status === "STALE" ? "需重新核准" :
              status.playback?.status === "UNAPPROVED" ? "未核准" : "尚未具備播放條件"}</p>
            <p role="status">{status.playback?.message}</p>
            {status.playback?.managerReview&&<div>
              <p>已儲存輸出欄位（僅供審查，不顯示資料值）：{status.playback.managerReview.columns.join("、")}</p>
              {status.playback.status!=="APPROVED"&&<label><input type="checkbox" disabled={busy||!canSubmit} checked={reviewed===status.playback.managerReview.fingerprint} onChange={e=>setReviewed(e.target.checked?status.playback!.managerReview!.fingerprint:null)}/> 已檢視目前 SQL、資料範圍及所有允許的查詢條件，確認所有輸出均不含可識別個人資料、敏感或其他不得公開資訊，適合公共顯示。</label>}
            </div>}
          </div>
          <button className="secondary-button" type="button" disabled={busy || !canSubmit || !hasPermission("EXECUTE_QUERY") ||
            !status.usage.active || !status.playback || status.playback.status === "BLOCKED" || !!status.playback.managerReview&&status.playback.status!=="APPROVED"&&reviewed!==status.playback.managerReview.fingerprint}
            onClick={() => void setPlayback(status.playback?.status !== "APPROVED")}>
            {status.playback?.status === "APPROVED" ? "撤銷播放核准" : "核准公共播放"}
          </button>
        </div>
        <div className="dataset-management-approval-row" role="group" aria-label="資料預覽安全狀態">
          <div>
            <strong>系統安全檢查（唯讀）</strong>
            <p>資料預覽：{status.previewSafety?.status === "POLICY_CONFIRMED"
              ? "欄位政策已確認" : status.previewSafety?.status === "MANAGER_APPROVED"
                ? "管理者已核准預覽" : "安全條件尚未具備"}</p>
            <p role="status">{status.previewSafety?.message ?? "請重新讀取安全狀態。"}</p>
            <p>核准使用不會自動公開未通過安全檢查的資料，也不會自動核准 Dashboard 公共播放。</p>
          </div>
        </div>
      </>}
    {!canSubmit && admin && <p role="status">請先儲存 Dataset 變更，再核准使用。</p>}
    {admin && <button type="button" className="secondary-button"
      disabled={busy} onClick={() => void reload()}>重新讀取核准狀態</button>}
    {message && <p role="status">{message}</p>}
  </section>;
}
