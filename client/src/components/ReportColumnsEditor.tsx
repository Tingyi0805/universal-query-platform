import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import "./ReportColumnsEditor.css";

type ReportColumn = {
  columnName: string;
  dataType: string | null;
  displayLabel: string;
  displayOrder: number;
  isVisible: boolean;
  width: number | null;
  displayFormat: string | null;
  alignment: "LEFT" | "CENTER" | "RIGHT";
  groupOrder: number | null;
  aggregateType: "NONE" | "SUM" | "AVG" | "MIN" | "MAX" | "COUNT";
};

export function ReportColumnsEditor({
  queryId,
  datasetId,
  onChanged,
}: {
  queryId: number;
  datasetId?: number;
  onChanged?: () => void | Promise<void>;
}) {
  const { accessToken, hasPermission } = useAuth();
  const [columns, setColumns] = useState<ReportColumn[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const identity = `${queryId}|${datasetId ?? ""}|${accessToken ?? ""}`;
  const live = useRef(identity), operation = useRef(0), locked = useRef(false);
  live.current = identity;
  const current = (seq: number) => live.current === identity && operation.current === seq;


  const load = useCallback(async (ownedSequence?: number) => {
    const seq = ownedSequence ?? ++operation.current;
    const active = () => live.current === identity && operation.current === seq;
    setLoading(true); setError("");
    try {
      const result = await apiRequest<{ columns: ReportColumn[] }>(
        `/query-definitions/${queryId}/report-columns`, {}, accessToken, active,
      );
      if (!active()) return false;
      setColumns(result.columns); setDirty(false); return true;
    } catch (e) {
      if (active()) setError(e instanceof Error ? e.message : "載入 Report 欄位失敗。");
      return false;
    } finally {
      if (active()) setLoading(false);
    }
  }, [accessToken, queryId, identity]);

  useEffect(() => {
    locked.current=false;setSyncing(false);setSaving(false);setColumns([]);setDirty(false);setNotice("");
    void load();
    return () => { ++operation.current; };
  }, [load]);

  async function syncFromDataset() {
    if (!datasetId || !hasPermission("DESIGN_QUERY") || !hasPermission("EXECUTE_QUERY") || locked.current || loading || dirty) return;
    if (!window.confirm("重新描述並儲存已儲存 Dataset 的欄位清單？此操作不執行資料列查詢、不核准資料、不自動發布 Query。")) return;
    locked.current=true;const seq=++operation.current;setSyncing(true);setError("");setNotice("");
    try {
      const response=await apiRequest<{trust:string;purpose:string;deliveryAllowed:boolean}>(`/datasets/${datasetId}/columns/sync`,{method:"POST",body:"{}"},accessToken,()=>current(seq));
      if(!current(seq))return;
      if(response.trust!=="UNBOUND_CANDIDATE"||response.purpose!=="DISPLAY_COLUMN_OPTIONS_ONLY"||response.deliveryAllowed!==false)throw new Error("欄位同步回應不符合安全契約。");
      if(await load(seq)&&current(seq))setNotice("Dataset 欄位已同步並重新載入 Report Designer；既有同名欄位版面維持原設定。請確認新增欄位及目前發布狀態。");
    } catch(e) { if(current(seq))setError(e instanceof Error?e.message:"Dataset 欄位同步失敗。"); }
    finally { if(current(seq)){locked.current=false;setSyncing(false);} }
  }

  function update(index: number, patch: Partial<ReportColumn>) {
    if (locked.current || loading) return;
    setDirty(true);
    setColumns((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (locked.current || loading || target < 0 || target >= columns.length) return;
    setDirty(true);

    setColumns((rows) => {
      const copy = [...rows];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy.map((row, displayOrder) => ({ ...row, displayOrder }));
    });
  }

  async function save() {
    if(locked.current||loading)return;
    locked.current=true;const seq=++operation.current;setSaving(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/query-definitions/${queryId}/report-columns`, {
        method: "PUT",
        body: JSON.stringify({
          columns: columns.map((column, index) => ({
            columnName: column.columnName,
            displayLabel: column.displayLabel,
            displayOrder: index,
            isVisible: column.isVisible,
            width: column.width,
            displayFormat: column.displayFormat || null,
            alignment: column.alignment,
            groupOrder: column.groupOrder,
            aggregateType: column.aggregateType,
          })),
        }),
      }, accessToken,()=>current(seq));
      if(!current(seq))return;
      setNotice("Report 欄位設定已儲存。");
      await load(seq);
      if(current(seq))await onChanged?.();
    } catch (e) {
      if(current(seq))setError(e instanceof Error ? e.message : "儲存 Report 欄位失敗。");
    } finally { if(current(seq)){locked.current=false;setSaving(false);} }
  }

  return (
    <section className="report-columns-editor">
      <div className="section-title">
        <div>
          <h2>Report Designer</h2>
          <p>控制查詢結果與 Excel 的欄位呈現。群組填 1、2、3… 代表群組層級；留白表示不群組。</p>
        </div>
        <div className="report-actions">
          <button className="secondary-button" type="button" disabled={loading||syncing||saving} onClick={() => {if(!dirty||window.confirm("捨棄尚未儲存的版面變更？"))void load();}}>重新讀取已儲存欄位</button>
          {datasetId&&hasPermission("DESIGN_QUERY")&&hasPermission("EXECUTE_QUERY")&&<button className="secondary-button" type="button" disabled={loading||syncing||saving||dirty} onClick={()=>void syncFromDataset()}>{syncing?"同步中…":"同步 Dataset 欄位"}</button>}
          {columns.length > 0 && <button className="primary-button" type="button" disabled={loading||syncing||saving} onClick={() => void save()}>{saving?"儲存中…":"儲存版面"}</button>}
        </div>
      </div>

      {error && <div className="form-error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      {loading ? (
        <div className="notice">欄位載入中…</div>
      ) : columns.length === 0 ? (
        <div className="empty-state">
          尚未取得 Dataset 輸出欄位。請使用「同步 Dataset 欄位」，或至 Dataset Designer 預覽並儲存欄位。
        </div>
      ) : (
        <div className="report-column-table-wrap">
          <table className="report-column-table">
            <thead>
              <tr>
                <th>順序</th>
                <th>顯示</th>
                <th>原欄位</th>
                <th>標題</th>
                <th>型別</th>
                <th>寬度</th>
                <th>格式</th>
                <th>對齊</th>
                <th>群組</th>
                <th>彙總</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((column, index) => (
                <tr key={column.columnName}>
                  <td>
                    <div className="order-buttons">
                      <button type="button" disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                      <button type="button" disabled={index === columns.length - 1} onClick={() => move(index, 1)}>↓</button>
                    </div>
                  </td>
                  <td><input type="checkbox" checked={column.isVisible} onChange={(e) => update(index, { isVisible: e.target.checked })} /></td>
                  <td><code>{column.columnName}</code></td>
                  <td><input value={column.displayLabel} onChange={(e) => update(index, { displayLabel: e.target.value })} /></td>
                  <td>{column.dataType || "—"}</td>
                  <td><input className="small-input" type="number" min={40} max={1000} value={column.width ?? ""}
                    onChange={(e) => update(index, { width: e.target.value ? Number(e.target.value) : null })} /></td>
                  <td><input className="format-input" placeholder="例如 yyyy/MM/dd"
                    value={column.displayFormat ?? ""} onChange={(e) => update(index, { displayFormat: e.target.value })} /></td>
                  <td>
                    <select className="alignment-select" value={column.alignment} onChange={(e) => update(index, { alignment: e.target.value as ReportColumn["alignment"] })}>
                      <option value="LEFT">左</option>
                      <option value="CENTER">中</option>
                      <option value="RIGHT">右</option>
                    </select>
                  </td>
                  <td><input className="small-input" type="number" min={1} max={100} placeholder="1"
                    title="1 = 第一層群組，2 = 第二層群組；留白 = 不群組"
                    value={column.groupOrder ?? ""}
                    onChange={(e) => update(index, { groupOrder: e.target.value === "" ? null : Number(e.target.value) })} /></td>
                  <td>
                    <select className="aggregate-select" value={column.aggregateType}
                      onChange={(e) => update(index, { aggregateType: e.target.value as ReportColumn["aggregateType"] })}>
                      {["NONE","SUM","AVG","MIN","MAX","COUNT"].map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
