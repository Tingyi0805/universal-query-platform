import { DatasetManagementApprovalPanel } from "../components/DatasetManagementApprovalPanel";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { DatasetParametersEditor } from "../components/DatasetParametersEditor";
import { VersionHistoryPanel } from "../components/VersionHistoryPanel";
import { ManagementListToolbar } from "../components/ManagementListToolbar";
import "./DatasetDesignerPage.css";

type DataSourceOption = {
  id: number;
  code: string;
  name: string;
  type: "SQLSERVER" | "ORACLE" | "MYSQL" | "POSTGRESQL" | "ODBC";
};

type DatasetRow = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  dataSourceId: number;
  dataSourceName?: string;
  dataSourceType?: "SQLSERVER" | "ORACLE" | "MYSQL" | "POSTGRESQL" | "ODBC";
  sqlText: string;
  maxRows: number;
  queryTimeoutSec: number | null;
  isActive: boolean;
  isArchived: boolean;
  archivedAtUtc: string | null;
  archivedByUserId: number | null;
  parameterNames: string[];
};

type PreviewParameter = {
  name: string;
  label: string;
  dataType: "STRING" | "NUMBER" | "DATE" | "DATETIME" | "BOOLEAN";
  controlType: "TEXT" | "NUMBER" | "DATE" | "DATETIME" | "SELECT" | "MULTISELECT" | "CHECKBOX";
  isRequired: boolean;
  defaultValue: string | null;
  optionMode: "NONE" | "FIXED" | "DATASET";
};

type PreviewOption = { value: unknown; label: string };

type QueryResult = {
  columns: { name: string; dataType?: string }[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  elapsedMs: number;
};

type FormState = {
  id?: number;
  code: string;
  name: string;
  description: string;
  dataSourceId: number | "";
  sqlText: string;
  maxRows: number;
  queryTimeoutSec: number | "";
  isActive: boolean;
  isArchived: boolean;
  archivedAtUtc: string | null;
};

const emptyForm: FormState = {
  code: "",
  name: "",
  description: "",
  dataSourceId: "",
  sqlText: "SELECT\n  *\nFROM YOUR_TABLE\nWHERE 1 = 1",
  maxRows: 500,
  queryTimeoutSec: "",
  isActive: false,
  isArchived: false,
  archivedAtUtc: null,
};

function definitionKey(form: Pick<FormState, "name"|"description"|"dataSourceId"|"sqlText"|"maxRows"|"queryTimeoutSec">) {
  return JSON.stringify([form.name.trim(),form.description.trim(),form.dataSourceId,form.sqlText.trim(),form.maxRows,form.queryTimeoutSec]);
}

function extractParameters(sqlText: string): string[] {
  return [...new Set(Array.from(sqlText.matchAll(/\{\{([A-Z][A-Z0-9_]*)\}\}/g), (match) => match[1]))];
}

export function DatasetDesignerPage() {
  const { accessToken, hasPermission } = useAuth();
  const [searchParams] = useSearchParams();
  const requestedEditor = Number(searchParams.get("datasetId"));
  const openedFromLink = useRef<number | null>(null);
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [dataSources, setDataSources] = useState<DataSourceOption[]>([]);
  const [form, setForm] = useState<FormState>(emptyForm);
  const currentForm = useRef(form);
  currentForm.current = form;
  const [savedSql, setSavedSql] = useState("");
  const [savedDefinitionKey, setSavedDefinitionKey] = useState("");
  const definitionDirty = definitionKey(form) !== savedDefinitionKey;
  const [savedDataSourceId, setSavedDataSourceId] = useState<number | "">("");
  const [sqlSaveRevision, setSqlSaveRevision] = useState(0);
  const [parameterValues, setParameterValues] = useState<Record<string, unknown>>({});
  const previewParameterSequence = useRef(0);
  const [previewParametersLoading, setPreviewParametersLoading] = useState(false);
  const [previewParameterError, setPreviewParameterError] = useState("");
  const [previewParameters, setPreviewParameters] = useState<PreviewParameter[]>([]);
  const [previewOptions, setPreviewOptions] = useState<Record<string, PreviewOption[]>>({});
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [columnCandidate, setColumnCandidate] = useState<{ columns: { name: string; dataType: string; ordinal: number }[];
    trust: "UNBOUND_CANDIDATE"; metadataState: "NOT_INITIALIZED"; deliveryAllowed: false } | null>(null);
  const [columnCandidateBusy, setColumnCandidateBusy] = useState(false);
  const [columnCandidateError, setColumnCandidateError] = useState("");
  const [columnSyncNotice, setColumnSyncNotice] = useState("");
  const [columnSyncBusy, setColumnSyncBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [versionRefreshKey, setVersionRefreshKey] = useState(0);
  const [datasetFilter, setDatasetFilter] = useState<"ACTIVE" | "INACTIVE" | "ARCHIVED">("ACTIVE");
  const [listSearch, setListSearch] = useState("");
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(20);
  const [listTotal, setListTotal] = useState(0);
  const [listTotalPages, setListTotalPages] = useState(1);

  const parameterNames = useMemo(() => extractParameters(form.sqlText), [form.sqlText]);
  useEffect(() => { setPreview(null); setColumnCandidate(null); setColumnCandidateError(""); setColumnSyncNotice(""); }, [form, sqlSaveRevision]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        page: String(listPage),
        pageSize: String(listPageSize),
        status: datasetFilter,
      });
      if (listSearch) params.set("search", listSearch);

      const [datasetResult, dataSourceResult] = await Promise.all([
        apiRequest<{
          datasets: DatasetRow[];
          total: number;
          totalPages: number;
        }>(`/datasets?${params.toString()}`, {}, accessToken),
        apiRequest<{ dataSources: DataSourceOption[] }>("/datasets/datasource-options", {}, accessToken),
      ]);
      setDatasets(datasetResult.datasets);
      setListTotal(datasetResult.total);
      setListTotalPages(datasetResult.totalPages);
      setDataSources(dataSourceResult.dataSources);
    } catch (e) {
      setError(e instanceof Error ? e.message : "載入 Dataset 失敗。");
    } finally {
      setLoading(false);
    }
  }, [accessToken, datasetFilter, listPage, listPageSize, listSearch]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const selected = datasets.find(item => item.id === requestedEditor);
    if (selected && openedFromLink.current !== requestedEditor) { openedFromLink.current = requestedEditor; selectDataset(selected); }
  }, [datasets, requestedEditor]);
  const loadPreviewParameterDefinitions = useCallback(async (datasetId?: number) => {
    const sequence = ++previewParameterSequence.current;
    setPreviewParameterError("");
    setPreviewParametersLoading(Boolean(datasetId));
    if (!datasetId) {
      setPreviewParameters([]);
      setPreviewOptions({});
      return;
    }

    try {
      const result = await apiRequest<{ parameters: PreviewParameter[]; preview: { detected: string[] } }>(
        `/datasets/${datasetId}/parameters`,
        {},
        accessToken,
      );
      if (sequence !== previewParameterSequence.current) return;
      setPreviewParameters(result.parameters);

      const optionParameters = result.parameters.filter((parameter) =>
        result.preview.detected.includes(parameter.name) && ["SELECT","MULTISELECT"].includes(parameter.controlType) && parameter.optionMode !== "NONE"
      );

      const optionEntries = await Promise.all(optionParameters.map(async (parameter) => {
        const response = await apiRequest<{ options: PreviewOption[] }>(
          `/datasets/${datasetId}/parameters/${parameter.name}/options`,
          {},
          accessToken,
        );
        return [parameter.name, response.options] as const;
      }));

      if (sequence === previewParameterSequence.current) setPreviewOptions(Object.fromEntries(optionEntries));
    } catch (e) {
      if (sequence !== previewParameterSequence.current) return;
      setPreviewParameterError(e instanceof Error ? e.message : "參數設定讀取失敗。");
      setPreviewParameters([]);
      setPreviewOptions({});
    } finally {
      if (sequence === previewParameterSequence.current) setPreviewParametersLoading(false);
    }
  }, [accessToken]);

  useEffect(() => { void loadPreviewParameterDefinitions(form.id); }, [form.id, loadPreviewParameterDefinitions]);


  function resetForm() {
    setForm(emptyForm);
    setSavedSql("");
    setSavedDefinitionKey("");
    setSavedDataSourceId("");
    setParameterValues({});
    setPreviewParameters([]);
    setPreviewOptions({});
    setPreview(null);
    setError("");
    setNotice("");
  }

  function selectDataset(dataset: DatasetRow) {
    setSavedSql(dataset.sqlText);
    setSavedDefinitionKey(definitionKey({...dataset,description:dataset.description??"",queryTimeoutSec:dataset.queryTimeoutSec??""}));
    setSavedDataSourceId(dataset.dataSourceId);
    setForm({
      id: dataset.id,
      code: dataset.code,
      name: dataset.name,
      description: dataset.description ?? "",
      dataSourceId: dataset.dataSourceId,
      sqlText: dataset.sqlText,
      maxRows: dataset.maxRows,
      queryTimeoutSec: dataset.queryTimeoutSec ?? "",
      isActive: dataset.isActive,
      isArchived: dataset.isArchived,
      archivedAtUtc: dataset.archivedAtUtc,
    });
    setParameterValues({});
    setPreview(null);
    setError("");
    setNotice("");
    void loadPreviewParameterDefinitions(dataset.id);
  }

  const payload = () => ({
    code: form.code.trim().toUpperCase(),
    name: form.name.trim(),
    description: form.description.trim() || null,
    dataSourceId: Number(form.dataSourceId),
    sqlText: form.sqlText,
    maxRows: Number(form.maxRows),
    queryTimeoutSec: form.queryTimeoutSec === "" ? null : Number(form.queryTimeoutSec),
    isActive: form.isActive,
  });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (form.isArchived) {
      setError("此 Dataset 已封存，請先還原後再修改。");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");

    try {
      if (!form.dataSourceId) {
        setError("請選擇資料來源。");
        return;
      }

      const submitted = payload();
      let savedId = form.id;
      if (form.id) {
        const updated = await apiRequest<{dataset?:DatasetRow}>(`/datasets/${form.id}`, {
          method: "PUT",
          body: JSON.stringify(submitted),
        }, accessToken);
        if (updated.dataset && currentForm.current.id === form.id) {
          const latest = updated.dataset;
          setForm(current => ({...current,isActive:latest.isActive}));
          setDatasetFilter(latest.isActive?"ACTIVE":"INACTIVE");
          setNotice(latest.isActive?"Dataset 已儲存，使用核准維持不變。":"Dataset 已儲存並停用，請由管理者核准並啟用。");
        } else {
          setNotice("Dataset 已儲存；異動後請確認使用核准狀態。");
        }
      } else {
        const created = await apiRequest<{ id: number; parameterNames: string[] }>("/datasets", {
          method: "POST",
          body: JSON.stringify(submitted),
        }, accessToken);
        savedId = created.id;
        setForm((current) => ({ ...current, id: created.id }));
        setNotice("Dataset 已建立，預設不開放使用；請由管理者核准。安全檢查仍適用。");
      }

      // The save API trims SQL. Keep the editor aligned with the saved definition.
      setForm(current => ({ ...current, sqlText: submitted.sqlText.trim() }));
      setSavedSql(submitted.sqlText.trim());
      setSavedDefinitionKey(definitionKey({...submitted,description:submitted.description??"",queryTimeoutSec:submitted.queryTimeoutSec??""}));
      setSavedDataSourceId(submitted.dataSourceId);
      setSqlSaveRevision((current) => current + 1);
      await load();
      await loadPreviewParameterDefinitions(savedId);
      setVersionRefreshKey((current) => current + 1);
    } catch (e) {
      setError(`Dataset 儲存失敗；未儲存內容已保留。${e instanceof Error ? e.message : "請稍後重試。"}`);
    } finally {
      setBusy(false);
    }
  }

  function renderPreviewParameter(name: string) {
    const definition = previewParameters.find((parameter) => parameter.name === name);
    const value = parameterValues[name];

    if (!definition) {
      return (
        <input
          value={String(value ?? "")}
          placeholder="預覽測試值"
          onChange={(e) => setParameterValues({ ...parameterValues, [name]: e.target.value })}
        />
      );
    }

    if (definition.controlType === "MULTISELECT") {
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <select
          multiple
          value={selected}
          size={Math.min(Math.max((previewOptions[name] ?? []).length, 3), 8)}
          onChange={(e) => setParameterValues({
            ...parameterValues,
            [name]: Array.from(e.target.selectedOptions, (option) => option.value),
          })}
        >
          {(previewOptions[name] ?? []).map((option, index) => (
            <option key={index} value={String(option.value)}>{option.label}</option>
          ))}
        </select>
      );
    }

    if (definition.controlType === "SELECT") {
      return (
        <select
          value={String(value ?? "")}
          onChange={(e) => setParameterValues({ ...parameterValues, [name]: e.target.value })}
        >
          <option value="">請選擇</option>
          {(previewOptions[name] ?? []).map((option, index) => (
            <option key={index} value={String(option.value)}>{option.label}</option>
          ))}
        </select>
      );
    }

    if (definition.controlType === "CHECKBOX") {
      return (
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(e) => setParameterValues({ ...parameterValues, [name]: e.target.checked })}
        />
      );
    }

    const inputType =
      definition.controlType === "NUMBER" ? "number" :
      definition.controlType === "DATE" ? "date" :
      definition.controlType === "DATETIME" ? "datetime-local" :
      "text";

    return (
      <input
        type={inputType}
        value={String(value ?? definition.defaultValue ?? "")}
        placeholder="預覽測試值"
        onChange={(e) => setParameterValues({ ...parameterValues, [name]: e.target.value })}
      />
    );
  }

  async function describeColumns() {
    if (!form.id || form.sqlText !== savedSql || form.dataSourceId !== savedDataSourceId) {
      setColumnCandidateError("請先儲存 Dataset 的 SQL 與資料來源。"); return;
    }
    if (!hasPermission("DESIGN_QUERY") || !hasPermission("EXECUTE_QUERY")) {
      setColumnCandidateError("欄位描述需要 DESIGN_QUERY 與 EXECUTE_QUERY 權限。"); return;
    }
    const requestedForm = form;
    setColumnCandidate(null);
    setColumnCandidateError("");
    setColumnSyncNotice("");
    setColumnCandidateBusy(true);
    try {
      const result = await apiRequest<{ columns: { name: string; dataType: string; ordinal: number }[];
        trust: "UNBOUND_CANDIDATE"; metadataState: "NOT_INITIALIZED"; deliveryAllowed: false }>(
        `/datasets/${form.id}/column-candidates`, {}, accessToken);
      if (currentForm.current !== requestedForm) {
        setColumnCandidateError("編輯內容已變更，請重新取得欄位。"); return;
      }
      if (result.trust !== "UNBOUND_CANDIDATE" || result.metadataState !== "NOT_INITIALIZED"
        || result.deliveryAllowed !== false || !Array.isArray(result.columns)) {
        setColumnCandidateError("欄位描述回應不符合安全契約。"); return;
      }
      setColumnCandidate(result);
    } catch (error) {
      setColumnCandidateError(error instanceof Error ? error.message : "取得欄位資訊失敗。");
    } finally { setColumnCandidateBusy(false); }
  }

  async function syncCandidateDisplayColumns() {
    if (!form.id || !columnCandidate || columnSyncBusy || columnCandidateBusy || busy
        || form.sqlText !== savedSql || form.dataSourceId !== savedDataSourceId) {
      setColumnCandidateError("請先儲存 Dataset，並重新取得目前版本的欄位候選清單。");
      return;
    }
    if (!hasPermission("DESIGN_QUERY") || !hasPermission("EXECUTE_QUERY")) {
      setColumnCandidateError("同步欄位需要 DESIGN_QUERY 與 EXECUTE_QUERY 權限。");
      return;
    }
    const requestedForm = form;
    setColumnSyncBusy(true); setColumnCandidateError(""); setColumnSyncNotice("");
    try {
      const result = await apiRequest<{columns: {name: string; dataType: string; ordinal: number}[];
        trust: "UNBOUND_CANDIDATE"; deliveryAllowed: false; purpose: "DISPLAY_COLUMN_OPTIONS_ONLY"}>(
          `/datasets/${form.id}/columns/sync`, {method: "POST", body: JSON.stringify({})}, accessToken);
      if (currentForm.current !== requestedForm) {
        setColumnCandidateError("同步期間 Dataset 已切換；請重新載入並確認欄位。"); return;
      }
      if (result.trust !== "UNBOUND_CANDIDATE" || result.deliveryAllowed !== false
          || result.purpose !== "DISPLAY_COLUMN_OPTIONS_ONLY" || !Array.isArray(result.columns)) {
        setColumnCandidateError("欄位同步回應不符合安全契約，請重新讀取。"); return;
      }
      setColumnSyncNotice("設計用欄位清單已儲存；尚未完成欄位安全分類，不代表已核准使用、資料預覽或公共播放。");
    } catch (e) {
      setColumnCandidateError(e instanceof Error ? e.message : "欄位候選同步失敗。");
    } finally { setColumnSyncBusy(false); }
  }

  async function runPreview(saveDisplayColumns = false) {
    if (!hasPermission("DESIGN_QUERY") || !hasPermission("EXECUTE_QUERY")) {
      setError("預覽需要 DESIGN_QUERY 與 EXECUTE_QUERY 權限，請聯絡管理者。"); return;
    }
    if (!form.id || form.sqlText !== savedSql || form.dataSourceId !== savedDataSourceId) {
      setError("請先儲存 Dataset；SQL／資料來源有修改時，須儲存後才可預覽。"); return;
    }
    if (definitionDirty) {
      setError("請先儲存 Dataset 的變更，再由管理者核准使用。"); return;
    }
    if (saveDisplayColumns && (!form.isActive || !hasPermission("MANAGE_USERS"))) {
      setError("請由管理者核准並啟用 Dataset 後，再預覽及儲存欄位。"); return;
    }
    if (form.id && (previewParametersLoading || previewParameterError)) {
      setError("參數設定尚未成功載入，請先重試讀取再執行預覽。");
      return;
    }
    const quotedParameter = form.sqlText.match(/'\s*\{\{([A-Z][A-Z0-9_]*)\}\}\s*'/);
    if (quotedParameter?.[1]) {
      setError(`參數 {{${quotedParameter[1]}}} 外面不可加單引號，請直接使用 {{${quotedParameter[1]}}}。`);
      setNotice("");
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
    setPreview(null);

    try {
      if (!form.dataSourceId) {
        setError("請選擇資料來源。");
        return;
      }

      const values = Object.fromEntries(
        parameterNames.map((name) => {
          const definition = previewParameters.find((parameter) => parameter.name === name);
          const fallback =
            definition?.controlType === "MULTISELECT" ? [] :
            definition?.controlType === "CHECKBOX" ? false :
            definition?.defaultValue ?? "";
          return [name, parameterValues[name] ?? fallback];
        }),
      );

      const context = await apiRequest<{ definitionVersion: string }>(`/datasets/${form.id}/design-preview/context`, {}, accessToken);
      if (currentForm.current !== form) throw new Error("編輯內容已變更，請儲存並重新確認後再預覽。");
      if (!/^[0-9a-f]{16}$/.test(context.definitionVersion)) throw new Error("預覽定義版本無效，請重新載入 Dataset。");
      const response = await apiRequest<{
        result: QueryResult;
        parameterNames: string[];
        displayColumnsSaved?: boolean;
      }>("/datasets/preview/run", {
        method: "POST",
        body: JSON.stringify({
          dataSourceId: Number(form.dataSourceId),
          sqlText: form.sqlText,
          values,
          maxRows: Math.min(Number(form.maxRows), 10000),
          queryTimeoutSec: form.queryTimeoutSec === "" ? null : Number(form.queryTimeoutSec),
          expectedDefinitionVersion: context.definitionVersion,
          ...(saveDisplayColumns ? {saveDisplayColumns:true} : {}),
          ...(form.id ? { datasetId: form.id } : {}),
        }),
      }, accessToken);

      if (currentForm.current !== form) throw new Error("編輯內容已變更，預覽結果已捨棄。請儲存並重新確認後再預覽。");
      if (saveDisplayColumns && response.displayColumnsSaved !== true) throw new Error("欄位尚未確認儲存，請重新確認版本。");
      setPreview(response.result);
      setNotice(`${response.displayColumnsSaved ? "已儲存實際欄位清單；" : ""}預覽完成：${response.result.rowCount} 筆，${response.result.elapsedMs} ms${response.result.truncated ? "（結果已截斷）" : ""}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "查詢預覽失敗。");
    } finally {
      setBusy(false);
    }
  }

  async function archiveSelected() {
    if (!form.id || form.isArchived) return;
    if (!window.confirm(`確定封存 Dataset「${form.name}」？封存後會停用，引用它的已發佈 Query 也會自動取消發佈。`)) return;

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ status: string; dataset: DatasetRow }>(
        `/datasets/${form.id}/archive`,
        { method: "POST" },
        accessToken,
      );
      selectDataset(result.dataset);
      setDatasetFilter("ARCHIVED");
      setNotice("Dataset 已封存；相關已發佈 Query 已自動取消發佈。");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "封存 Dataset 失敗。");
    } finally {
      setBusy(false);
    }
  }

  async function restoreSelected() {
    if (!form.id || !form.isArchived) return;
    if (!window.confirm(`確定還原 Dataset「${form.name}」？還原後會維持停用，請確認設定後再啟用。`)) return;

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ status: string; dataset: DatasetRow }>(
        `/datasets/${form.id}/restore`,
        { method: "POST" },
        accessToken,
      );
      selectDataset(result.dataset);
      setDatasetFilter("INACTIVE");
      setNotice("Dataset 已還原，目前為停用狀態。");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "還原 Dataset 失敗。");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!form.id) return;

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const impact = await apiRequest<{
        canDelete: boolean;
        queryCount: number;
        lookupReferenceCount: number;
        auditCount: number;
      }>(`/datasets/${form.id}/delete-impact`, {}, accessToken);

      if (!impact.canDelete) {
        const details = [
          impact.queryCount > 0 ? `${impact.queryCount} 個 Query` : "",
          impact.lookupReferenceCount > 0 ? `${impact.lookupReferenceCount} 個參數選項來源` : "",
          impact.auditCount > 0 ? `${impact.auditCount} 筆稽核紀錄` : "",
        ].filter(Boolean).join("、");

        setError(
          `Dataset「${form.name}」仍有${details ? ` ${details}` : "其他關聯資料"}，不能永久刪除，請改用「封存」。`,
        );
        return;
      }

      if (!window.confirm(`確定永久刪除 Dataset「${form.name}」？此操作無法復原。`)) return;

      await apiRequest(`/datasets/${form.id}`, { method: "DELETE" }, accessToken);
      resetForm();
      setNotice("Dataset 已刪除。");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "刪除 Dataset 失敗。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell dataset-page">
      <div className="page-toolbar">
        <div>
          <p className="eyebrow">Query Designer</p>
          <h1>Dataset / Query Designer</h1>
          <p className="subtitle">建立唯讀 Dataset，使用 <code>{"{{PARAM_NAME}}"}</code> 定義安全 Bind Parameter。</p>
        </div>
        <Link className="secondary-button link-button" to="/">返回首頁</Link>
      </div>

      {error && <section className="form-error">{error}</section>}
      {notice && <section className="notice">{notice}</section>}

      <div className="designer-layout">
        <aside className="dataset-list">
          <div className="section-title">
            <h2>Datasets</h2>
            <button className="secondary-button" type="button" onClick={resetForm}>＋新增</button>
          </div>

          <div className="dataset-status-filter" role="tablist" aria-label="Dataset 狀態">
            <button type="button" className={datasetFilter === "ACTIVE" ? "active" : ""}
              onClick={() => { setDatasetFilter("ACTIVE"); setListPage(1); resetForm(); }}>
              啟用
            </button>
            <button type="button" className={datasetFilter === "INACTIVE" ? "active" : ""}
              onClick={() => { setDatasetFilter("INACTIVE"); setListPage(1); resetForm(); }}>
              停用
            </button>
            <button type="button" className={datasetFilter === "ARCHIVED" ? "active" : ""}
              onClick={() => { setDatasetFilter("ARCHIVED"); setListPage(1); resetForm(); }}>
              已封存
            </button>
          </div>

          <ManagementListToolbar
            compact
            search={listSearch}
            onSearch={(value) => { setListSearch(value); setListPage(1); }}
            page={listPage}
            pageSize={listPageSize}
            total={listTotal}
            totalPages={listTotalPages}
            onPageChange={setListPage}
            onPageSizeChange={(value) => { setListPageSize(value); setListPage(1); }}
          />

          {loading ? <div className="notice">載入中…</div> : datasets.map((dataset) => (
            <button
              type="button"
              className={`dataset-item ${form.id === dataset.id ? "selected" : ""}`}
              key={dataset.id}
              onClick={() => selectDataset(dataset)}
            >
              <strong>{dataset.name}</strong>
              <small>{dataset.code}</small>
              <span>
                {dataset.dataSourceName} · {dataset.dataSourceType} · {dataset.isArchived ? "已封存" : dataset.isActive ? "啟用" : "停用"}
              </span>
            </button>
          ))}

          {!loading && datasets.length === 0 && <div className="empty-state">目前沒有符合條件的 Dataset。</div>}
        </aside>

        <section className="designer-editor">
          <form className={form.isArchived ? "archived-form" : ""} onSubmit={save}>
            <div className="section-title">
              <h2>{form.id ? "編輯 Dataset" : "新增 Dataset"}</h2>
              {form.isArchived ? (
                <span className="dataset-archive-badge">Archived</span>
              ) : (
              <span className="dataset-approval-summary-status">{form.isActive ? "已啟用（由管理者核准）" : "未核准使用"}</span>
              )}
            </div>

            {form.isArchived && (
              <div className="archive-notice">
                此 Dataset 已封存，只供查閱。{form.archivedAtUtc ? `封存時間：${new Date(form.archivedAtUtc).toLocaleString("zh-TW")}` : ""}
              </div>
            )}

            <div className="form-grid two">
              <label>代碼
                <input value={form.code} disabled={Boolean(form.id)}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
              </label>
              <label>名稱
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
            </div>

            <label>說明
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>

            <div className="form-grid three">
              <label>資料來源
                <select value={form.dataSourceId}
                  onChange={(e) => setForm({ ...form, dataSourceId: e.target.value ? Number(e.target.value) : "" })}>
                  <option value="">請選擇</option>
                  {dataSources.map((source) => (
                    <option value={source.id} key={source.id}>
                      {source.name} ({source.type})
                    </option>
                  ))}
                </select>
              </label>
              <label>最大筆數
                <input type="number" min={1} max={10000} value={form.maxRows}
                  onChange={(e) => setForm({ ...form, maxRows: Number(e.target.value) })} />
              </label>
              <label>Timeout（秒）
                <input type="number" min={1} max={3600} placeholder="沿用 DataSource"
                  value={form.queryTimeoutSec}
                  onChange={(e) => setForm({ ...form, queryTimeoutSec: e.target.value ? Number(e.target.value) : "" })} />
              </label>
            </div>

            <label className="sql-label">
              SQL（僅允許 SELECT / WITH）
              <small className="field-hint">Bind Parameter 請直接寫 <code>{"{{PARAM}}"}</code>，不要寫成 <code>{"'{{PARAM}}'"}</code>。</small>
              <textarea spellCheck={false} value={form.sqlText}
                onChange={(e) => setForm({ ...form, sqlText: e.target.value })} />
            </label>

            <p role="status">{form.sqlText !== savedSql || form.dataSourceId !== savedDataSourceId
              ? "編輯中 SQL／資料來源尚未儲存。下方 Parameter Designer 差異依已儲存 SQL 計算；本區參數依編輯中 SQL 偵測。"
              : "SQL／資料來源與已儲存設定一致。Parameter Designer 差異依已儲存 SQL 計算。"}</p>
            <p>新增或異動 Dataset 後自動停用，需由管理者核准並啟用；無變更的儲存不撤銷核准。公共播放維持獨立核准。</p>
            <div className="parameter-panel">
              <div>
                <strong>偵測到的參數</strong>
                <p>語法：<code>{"{{PARAM_NAME}}"}</code></p>
              </div>
              {previewParametersLoading ? <div className="notice">參數設定載入中…</div> : previewParameterError ? <div className="form-error" role="alert">參數設定讀取失敗：{previewParameterError}</div> : parameterNames.length === 0 ? (
                <span className="muted">此 SQL 沒有參數。</span>
              ) : (
                <div className="parameter-grid">
                  {parameterNames.map((name) => {
                    const definition = previewParameters.find((parameter) => parameter.name === name);
                    return (
                      <label key={name}>
                        {definition?.label || name}
                        {renderPreviewParameter(name)}
                        {definition?.controlType === "MULTISELECT" && (
                          <small className="field-hint">可按 Ctrl（Mac：Command）選取多個值。</small>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <section className="preview-panel" aria-label="SQL 欄位候選預覽">
              <h3>SQL 欄位候選預覽（選用，不讀取資料列）</h3>
              <p>一般流程：儲存 Dataset → 管理者核准啟用 → 預覽並儲存欄位。下方 Metadata Describe 為選用工具，不是必要步驟。</p>
              <p>支援已儲存且可安全描述的 SQL Server／Oracle SELECT 與標量參數；MULTISELECT 缺少固定長度契約時拒絕。此處僅提供尚未認證的候選欄位描述，不會讀取資料列，也不會建立可信分類或解除預覽限制；資料預覽與播放仍需完成安全確認。</p>
              <button type="button" disabled={busy || columnCandidateBusy || !form.id || form.isArchived}
                onClick={() => void describeColumns()}>{columnCandidateBusy ? "讀取欄位中…" : "取得 SQL 欄位名稱及型別"}</button>
              {columnCandidateError && <p role="alert">{columnCandidateError}</p>}
              {columnSyncNotice && <p role="status">{columnSyncNotice}</p>}
              {columnCandidate && <>
                <p role="status">UNBOUND_CANDIDATE · 尚未初始化 · 禁止資料列交付</p>
                <table className="preview-table">
                  <thead><tr><th>順序</th><th>欄位名稱</th><th>SQL 型別</th></tr></thead>
                  <tbody>{columnCandidate.columns.map(item => <tr key={item.ordinal}>
                    <td>{item.ordinal}</td><td>{item.name}</td><td>{item.dataType}</td>
                  </tr>)}</tbody>
                </table>
                <p>可將取得的欄位名稱與型別儲存為設計參考，管理者只需核准 Dataset 是否可使用；欄位清單本身不代表取得資料列授權。</p>
                <button type="button" className="secondary-button"
                  disabled={busy || columnSyncBusy || columnCandidateBusy || !form.id || form.isArchived
                    || form.sqlText !== savedSql || form.dataSourceId !== savedDataSourceId}
                  onClick={() => void syncCandidateDisplayColumns()}>
                  {columnSyncBusy ? "儲存欄位中…" : "儲存欄位候選清單（僅供設計）"}
                </button>
              </>}
            </section>
            <div className="form-actions">
              {!form.isArchived ? (
                <>
                  <button className="primary-button" disabled={busy} type="submit">
                    {busy ? "處理中…" : "儲存 Dataset"}
                  </button>
                  <button className="secondary-button" disabled={busy} type="button" onClick={() => void runPreview()}>
                    執行預覽
                  </button>
                  {form.id && hasPermission("MANAGE_USERS") && <button className="secondary-button"
                    disabled={busy || !form.isActive || definitionDirty} type="button" onClick={() => void runPreview(true)}>
                    預覽並儲存欄位
                  </button>}
                  {form.id && (
                    <button className="secondary-button" disabled={busy} type="button" onClick={() => void archiveSelected()}>
                      封存
                    </button>
                  )}
                  {form.id && (
                    <button className="danger-button" disabled={busy} type="button" onClick={() => void remove()}>
                      永久刪除
                    </button>
                  )}
                </>
              ) : (
                <button className="secondary-button" disabled={busy} type="button" onClick={() => void restoreSelected()}>
                  還原為停用
                </button>
              )}
            </div>
          </form>

          {form.id && (
            <VersionHistoryPanel
              basePath={`/datasets/${form.id}`}
              entityLabel={`Dataset「${form.name}」`}
              refreshKey={versionRefreshKey}
              disabled={form.isArchived}
              onRestored={async () => {
                const result = await apiRequest<{ dataset: DatasetRow }>(
                  `/datasets/${form.id}`,
                  {},
                  accessToken,
                );
                selectDataset(result.dataset);
                setDatasetFilter("INACTIVE");
                setVersionRefreshKey((current) => current + 1);
                await load();
              }}
            />
          )}

          {form.id && !form.isArchived && (
            <DatasetParametersEditor
              datasetId={form.id}
              sqlSaveRevision={sqlSaveRevision}
              datasets={datasets
                .filter((dataset) => !dataset.isArchived)
                .map((dataset) => ({ id: dataset.id, code: dataset.code, name: dataset.name }))}
              onChanged={async () => {
                const id = form.id;
                if (!id) return;
                const latest = await apiRequest<{dataset:DatasetRow}>(`/datasets/${id}`,{},accessToken);
                if (currentForm.current.id !== id) return;
                setForm(current=>({...current,isActive:latest.dataset.isActive}));
                setDatasetFilter(latest.dataset.isActive?"ACTIVE":"INACTIVE");
                setSqlSaveRevision(current=>current+1);
                await load();
                await loadPreviewParameterDefinitions(id);
                setVersionRefreshKey((current) => current + 1);
              }}
            />
          )}

          {form.id && !form.isArchived && <DatasetManagementApprovalPanel
            key={form.id}
            datasetId={form.id}
            revision={sqlSaveRevision}
            canSubmit={!busy && !definitionDirty}
            onUpdated={async () => {
              if (!form.id) return;
              const latest = await apiRequest<{ dataset: DatasetRow }>("/datasets/" + form.id, {}, accessToken);
              selectDataset(latest.dataset);
              setDatasetFilter(latest.dataset.isActive?"ACTIVE":"INACTIVE");
              await load();
            }}
          />}

          {preview && (
            <section className="preview-panel">
              <div className="section-title">
                <h2>預覽結果</h2>
                <span>{preview.rowCount} 筆 · {preview.elapsedMs} ms</span>
              </div>
              <div className="preview-table-wrap">
                <table className="preview-table">
                  <thead>
                    <tr>
                      {preview.columns.map((column) => (
                        <th key={column.name}>
                          {column.name}
                          {column.dataType && <small>{column.dataType}</small>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row, index) => (
                      <tr key={index}>
                        {preview.columns.map((column) => (
                          <td key={column.name}>{row[column.name] == null ? "" : String(row[column.name])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </section>
      </div>
    </main>
  );
}
