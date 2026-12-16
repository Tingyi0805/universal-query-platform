import { getDatasetPublicDisplay } from "../dataset/datasetPublicDisplay.repository.js";
import {managerPublicReceiptDigest,type ManagerPublicDisplayState} from "../dataset/datasetManagerPublicDisplay.repository.js";
import type { readWholeQueryApproval } from "../queryDefinition/queryManagerApprovedDelivery.js";
import { assertWholeResultShape, WholeResultApprovalError } from "../dataset/datasetWholeResultApproval.js";
import { resolveDatasetPublicDisplayMasks } from "../dataset/datasetPublicDisplayPolicy.js";
import { dashboardSecurityFailure } from "./dashboardSecurityFailure.js";
import { getDatasetPatientAuditConfig } from "../dataset/patientAuditConfig.repository.js";
import { createHash } from "node:crypto";
import { QuerySourceError } from "./dashboardQuerySources.service.js";
import { safeParameterFailure } from "./dashboardQuerySources.repository.js";
import { runtimeParameterDefinitions } from "../dataset/parameterSync.js";
import { coerceRuntimeParameters } from "../dataset/parameter.service.js";
import { dashboardQueryExecutor } from "./dashboardQueryExecutor.js";
import { createDashboardPageSnapshot, getDashboardPageSnapshot } from "./dashboardPageSnapshot.js";
import { assertDatasetSensitivityPolicy, assertDashboardResultColumns, maskDeviceRows, resolveDeviceColumnMask } from "./dashboardDeviceMasking.js";

export type ExecutionBinding = {
  dashboardId: number; sourceId: number; sourceKey: string; queryDefinitionId: number | null; bindingRevision: number;
  deviceMasks?: unknown; deviceTypes?: unknown; sourceMasks?: unknown;
  managed: boolean; dashboardActive: boolean; enabled: boolean; parameters: Record<string, unknown>;
  mode?: string; modeRevision?: number; referenced?: boolean;
  refreshSeconds: number; pageSeconds: number; pageSize: number; maxRows: number | null;
};
export type ExecutionSubject = { context?: "designer" | "user" | "device" | "admin-preview"; expiresAt?: number; userId: number; tokenVersion: number; tokenHash: string; deviceId?: number;
  verifyDevice?: () => Promise<{ deviceId: number; userId: number; tokenVersion: number; fingerprint: string }> };
export type ExecutionDependencies = {
  loadUserSources?: (id: number) => Promise<{ keys: string[]; references: string[]; version: string }>;
  loadBinding: (dashboardId: number, sourceKey: string) => Promise<ExecutionBinding>;
  getApprovalEvidence: typeof import("./dashboardApproval.repository.js").getDashboardApprovalEvidence;
  getSession: typeof import("../auth/auth.repository.js").getTokenSessionState;
  getQuery: typeof import("../queryDefinition/queryDefinition.repository.js").getQueryDefinition;
  getAccess: typeof import("../queryDefinition/queryDefinition.repository.js").getEffectiveQueryAccess;
  getAccessRevision: typeof import("../queryDefinition/queryAccess.repository.js").getQueryAccessRevision;
  getDataset: typeof import("../dataset/dataset.repository.js").getDataset;
  getParameters: typeof import("../dataset/parameter.repository.js").listDatasetParameters;
  getDataSource: typeof import("../datasource/datasource.repository.js").getDataSourcePlaybackState;
  getPublicDisplay?: typeof getDatasetPublicDisplay;
  getManagerApproval?: typeof readWholeQueryApproval;
  getManagerPublicDisplay?: (datasetId:number)=>Promise<ManagerPublicDisplayState>;
  auditManagerPublicPage?: (input:{dashboardId:number;queryId:number;datasetId:number;sourceKey:string;deviceId?:number;userId:number;page:number;rowCount:number;decisionId:string})=>Promise<number>;
  getSensitivity: typeof import("../dataset/datasetSensitiveColumn.repository.js").getDatasetSensitivitySnapshot;
  execute: typeof import("../dataset/dataset.service.js").executeSavedDataset;
  audit: typeof import("../audit/patientDisclosure.service.js").auditPatientListIfConfigured;
  getPatientAuditConfig?: typeof getDatasetPatientAuditConfig;
};
export function createQuerySourceExecution(deps: ExecutionDependencies, enabled: (device?: boolean, context?: ExecutionSubject["context"]) => boolean) {
  const approvalEvidence = async (id: number) => {
    // Server-only reader validates 919 catalog and reads parent/all-source rowversions
    // together. Never infer a version from approval JSON, timestamps or client input.
    const evidence = await deps.getApprovalEvidence(id);
    if (typeof evidence !== "string" || evidence.length !== 64 || !/^[a-f0-9]{64}$/.test(evidence))
      throw new QuerySourceError("SECURITY_SCHEMA_REQUIRED", 503);
    return evidence;
  };
  const readSingleState = async (id: number, key: string, subject: ExecutionSubject) => {
    const context = subject.context ?? (subject.deviceId !== undefined ? "device" : "designer");
    if (!enabled(subject.deviceId !== undefined, context)) throw new QuerySourceError("QUERY_SOURCE_EXECUTION_DISABLED", 404);
    if ((context === "device") !== (subject.deviceId !== undefined)) throw new QuerySourceError("INVALID_EXECUTION_CONTEXT", 403);
    if ((context === "user" || context === "admin-preview") && (!Number.isSafeInteger(subject.expiresAt) || subject.expiresAt! * 1000 <= Date.now())) throw new QuerySourceError("TOKEN_REVOKED", 401);
    const proof = subject.deviceId !== undefined ? await subject.verifyDevice?.() : undefined;
    if (subject.deviceId !== undefined && (!proof || proof.deviceId !== subject.deviceId || proof.userId !== subject.userId || proof.tokenVersion !== subject.tokenVersion))
      throw new QuerySourceError("DASHBOARD_DEVICE_UNAUTHORIZED", 401);
    const session = await deps.getSession(subject.userId);
    if (!session?.isActive || session.tokenVersion !== subject.tokenVersion) throw new QuerySourceError("TOKEN_REVOKED", 401);
    if (!session.permissions.includes(context === "user" ? "VIEW_QUERY" : "DESIGN_QUERY") || !session.permissions.includes("EXECUTE_QUERY"))
      throw new QuerySourceError(subject.deviceId !== undefined ? "DASHBOARD_DEVICE_UNAUTHORIZED" : "QUERY_SOURCE_PERMISSION_REVOKED", subject.deviceId !== undefined ? 401 : 403);
    const approvals = await approvalEvidence(id);
    const binding = await deps.loadBinding(id, key);
    if (context === "admin-preview" && (!["LEGACY", "QUERY_ONLY", "QUERY_ONLY_DISABLED"].includes(binding.mode ?? "") ||
        binding.mode === "QUERY_ONLY" && !binding.dashboardActive)) throw new QuerySourceError("QUERY_SOURCE_MODE_NOT_ACTIVATED");
    if (context === "user" || context === "device" || context === "admin-preview" && binding.dashboardActive) {
      if (binding.mode !== "QUERY_ONLY" || !binding.modeRevision || !binding.dashboardActive || !binding.managed)
        throw new QuerySourceError("QUERY_SOURCE_MODE_NOT_ACTIVATED");
      if (context === "device" && key !== "PRIMARY" && !binding.referenced) throw new QuerySourceError("DASHBOARD_SOURCE_NOT_IN_LAYOUT", 403);
    } else if (!binding.managed || binding.dashboardActive) throw new QuerySourceError("QUERY_SOURCE_PREVIEW_REQUIRES_STAGED_DASHBOARD");
    if (!binding.enabled) throw new QuerySourceError("QUERY_SOURCE_DISABLED");
    if (binding.queryDefinitionId === null) throw new QuerySourceError("QUERY_SOURCE_PENDING_CONVERSION");
    if (binding.dashboardId !== id || binding.sourceKey !== key || !Number.isSafeInteger(binding.sourceId) || binding.sourceId < 1 ||
        !Number.isSafeInteger(binding.bindingRevision) || binding.bindingRevision < 1 ||
        !Number.isInteger(binding.maxRows) || binding.maxRows! < 1 || binding.maxRows! > 10000 ||
        !Number.isInteger(binding.pageSize) || binding.pageSize < 1 || binding.pageSize > 100 ||
        !Number.isInteger(binding.refreshSeconds) || binding.refreshSeconds < 5 || binding.refreshSeconds > 3600 ||
        !Number.isInteger(binding.pageSeconds) || binding.pageSeconds < 5 || binding.pageSeconds > 3600)
      throw new QuerySourceError("QUERY_SOURCE_BINDING_INVALID");
    const query = await deps.getQuery(binding.queryDefinitionId);
    if (!query?.isActive || !query.isPublished || query.isArchived || query.id !== binding.queryDefinitionId) throw new QuerySourceError("QUERY_SOURCE_QUERY_NOT_AVAILABLE");
    const access = await deps.getAccess(subject.userId, query.id);
    if (!access?.canView || !access.canExecute) throw new QuerySourceError("QUERY_SOURCE_QUERY_FORBIDDEN", 403);
    const dataset = await deps.getDataset(query.datasetId); // Never read historical DatasetId.
    if (!dataset?.isActive || dataset.isArchived || dataset.id !== query.datasetId) throw new QuerySourceError("QUERY_SOURCE_DATASET_NOT_AVAILABLE");
    const source = await deps.getDataSource(dataset.dataSourceId);
    if (!source?.isActive) throw new QuerySourceError("QUERY_SOURCE_DATASOURCE_DISABLED");
    const definitions = await deps.getParameters(dataset.id);
    try { coerceRuntimeParameters(runtimeParameterDefinitions(dataset.sqlText, definitions), binding.parameters); }
    catch (error) { safeParameterFailure(error); }
    const sensitivity = await deps.getSensitivity(dataset.id);
    let managerApproval: Awaited<ReturnType<typeof readWholeQueryApproval>> | null = null;
    let managerPublicDisplay: ManagerPublicDisplayState|null=null;
    const privatePreview=!binding.dashboardActive&&(context==="designer"||context==="admin-preview");
    const publicPlayback=binding.dashboardActive&&(context==="user"||context==="device"||context==="admin-preview");
    try { assertDatasetSensitivityPolicy(sensitivity); } catch (error) {
      if (error instanceof Error && error.message === "DASHBOARD_SENSITIVITY_POLICY_REQUIRED"
          && sensitivity?.version === 0 && Array.isArray(sensitivity.columns) && sensitivity.columns.length === 0
          && deps.getManagerApproval && (privatePreview&&session.permissions.includes("MANAGE_USERS")||
              publicPlayback&&deps.getManagerPublicDisplay&&deps.auditManagerPublicPage)) {
        try { managerApproval = await deps.getManagerApproval(query.id, dataset.id); }
        catch { throw new QuerySourceError("QUERY_SOURCE_MANAGER_APPROVAL_REQUIRED", 409); }
        if (managerApproval.approval.datasetId !== dataset.id ||
            managerApproval.approval.dataSourceId !== dataset.dataSourceId)
          throw new QuerySourceError("QUERY_SOURCE_MANAGER_APPROVAL_REQUIRED", 409);
        if(publicPlayback){
          // An internal receipt alone is never a public grant. Both independent
          // evidence reads must agree on this exact publication and manifest.
          try{managerPublicDisplay=await deps.getManagerPublicDisplay!(dataset.id);}
          catch{throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);}
          if(managerPublicDisplay.status!=="APPROVED"||!managerPublicDisplay.decisionId||
             managerPublicDisplay.queryProofs[String(query.id)]!==managerPublicReceiptDigest(managerApproval)||
             JSON.stringify(managerPublicDisplay.columns)!==JSON.stringify(managerApproval.approval.columns))
            throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);
        }
      } else {
        throw new QuerySourceError(error instanceof Error && error.message === "DASHBOARD_SENSITIVITY_POLICY_REQUIRED"
          ? "QUERY_SOURCE_SENSITIVITY_POLICY_REQUIRED" : "QUERY_SOURCE_SENSITIVITY_POLICY_INVALID", 503);
      }
    }
    const publicDisplay = privatePreview||managerPublicDisplay ? null : await (deps.getPublicDisplay ?? getDatasetPublicDisplay)(dataset.id);
    if (publicDisplay && (publicDisplay.status !== "CONFIRMED" || !publicDisplay.policy?.confirmed || publicDisplay.sensitivityVersion !== sensitivity.version))
      throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);
    if(publicDisplay&&!Object.keys(resolveDatasetPublicDisplayMasks(sensitivity,publicDisplay.policy,sensitivity.columns.map(r=>r.columnName))).length)throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);
    const accessRevision = await deps.getAccessRevision(query.id);
    // Binding/masks and policy are read independently. Bracket those reads so a
    // concurrent write (including A→B→A) cannot produce an apparently current mix.
    if (await approvalEvidence(id) !== approvals) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
    const modeVersion = context === "device" ? `QUERY_ONLY_DEVICE_V1:${binding.modeRevision}` : context === "user" ? `QUERY_ONLY_USER_V1:${binding.modeRevision}` : context === "admin-preview" ? `QUERY_ONLY_ADMIN_PREVIEW_V1:${binding.modeRevision ?? 0}` : "QUERY_ONLY_PREVIEW_V1";
    const fingerprint = createHash("sha256").update(JSON.stringify({ approvals, context, modeVersion, proof, subject, binding, query,
      session, access, accessRevision, dataset, source, definitions, sensitivity, publicDisplay, managerApproval, managerPublicDisplay })).digest("hex");
    return { fingerprint, approvals, binding, query, dataset, sensitivity, publicDisplay, managerApproval, managerPublicDisplay, accessRevision, modeVersion };
  };
  const readState = async (id: number, key: string, subject: ExecutionSubject) => {
    if (subject.context !== "user") return readSingleState(id, key, subject);
    if (!deps.loadUserSources) throw new QuerySourceError("QUERY_SOURCE_SCHEMA_REQUIRED", 503);
    const proof = await approvalEvidence(id), catalog = await deps.loadUserSources(id);
    if (!catalog.keys.includes("PRIMARY") || !catalog.keys.includes(key) || (key !== "PRIMARY" && !catalog.references.includes(key)))
      throw new QuerySourceError("DASHBOARD_SOURCE_NOT_IN_LAYOUT", 403);
    const initial = await readSingleState(id, key, subject), related: string[] = [];
    for (const sibling of catalog.keys) {
      const item = sibling === key ? initial : await readSingleState(id, sibling, subject);
      if (item.approvals !== proof) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
      related.push(item.fingerprint);
    }
    if (JSON.stringify(await deps.loadUserSources(id)) !== JSON.stringify(catalog) || await approvalEvidence(id) !== proof)
      throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
    return { ...initial, fingerprint: createHash("sha256").update(JSON.stringify([catalog, related, initial.fingerprint])).digest("hex") };
  };
  const state: typeof readState = async (...args) => {
    try { return await readState(...args); }
    catch (error) { const safe = dashboardSecurityFailure(error); if (safe) throw new QuerySourceError(safe.code, safe.status); throw error; }
  };
  return {
    async inspect(id: number, subject: ExecutionSubject) {
      const current = await state(id, "PRIMARY", subject);
      return { fingerprint: current.fingerprint, modeVersion: current.modeVersion };
    },
    async page(id: number, key: string, subject: ExecutionSubject, input: { page: number; snapshotId?: string }) {
      const initial = await state(id, key, subject);
      const { binding, query, dataset, sensitivity, modeVersion } = initial;
      const ownerId = subject.deviceId ?? -subject.userId;
      let snapshot = input.snapshotId ? getDashboardPageSnapshot(input.snapshotId, ownerId, id) : null;
      if (input.snapshotId && (!snapshot || snapshot.sourceKey !== key || snapshot.executionContext !== (subject.context ?? (subject.deviceId !== undefined ? "device" : "designer")) || snapshot.modeVersion !== modeVersion ||
          snapshot.queryId !== query.id || snapshot.bindingRevision !== binding.bindingRevision ||
          snapshot.bindingFingerprint !== initial.fingerprint)) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
      const current = async () => {
        if ((await state(id, key, subject)).fingerprint !== initial.fingerprint) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
      };
      if (!snapshot) {
        const result = await dashboardQueryExecutor.run(`${modeVersion}:${id}:${key}:${initial.fingerprint}`,
          async () => {
            try { return await deps.execute(query.datasetId, binding.parameters, binding.maxRows!); }
            catch (error) {
              if (error instanceof Error && /^PARAMETER_[A-Z_]+(?::|$)/.test(error.message)) safeParameterFailure(error);
              throw error;
            }
          });
        await current();
        if (initial.managerApproval) {
          try { assertWholeResultShape(initial.managerApproval.approval, result.columns, result.rows); }
          catch (error) { if (error instanceof WholeResultApprovalError) throw new QuerySourceError(error.code, 409); throw error; }
        }
        const maxRows = Math.min(binding.maxRows!, dataset.maxRows);
        if (result.rows.length > maxRows) throw new QuerySourceError("QUERY_SOURCE_ROW_LIMIT");
        snapshot = createDashboardPageSnapshot({ deviceId: ownerId, dashboardId: id, queryId: query.id, datasetId: dataset.id,
          executionContext: subject.context ?? (subject.deviceId !== undefined ? "device" : "designer"), sourceKey: key, sourceId: binding.sourceId, bindingRevision: binding.bindingRevision, accessRevision: initial.accessRevision,
          authorizationRevision: subject.tokenVersion, modeVersion, bindingFingerprint: initial.fingerprint,
          sensitivityVersion: sensitivity.version, sourceScope: `datasource:${dataset.dataSourceId}:dashboard:${id}:source:${key}`,
          ttlSeconds: binding.refreshSeconds, executionMs: typeof result.elapsedMs === "number" && Number.isFinite(result.elapsedMs) && result.elapsedMs>=0 ? result.elapsedMs : null, truncated: typeof result.truncated === "boolean" ? result.truncated : null, columns: result.columns, rows: result.rows });
      }
      const totalPages = Math.max(1, Math.ceil(snapshot.rows.length / binding.pageSize));
      if (input.page > totalPages) throw new QuerySourceError("DASHBOARD_PAGE_OUT_OF_RANGE", 400);
      const rawRows = snapshot.rows.slice((input.page - 1) * binding.pageSize, input.page * binding.pageSize);
      assertDashboardResultColumns(snapshot.columns,rawRows);
      if (initial.managerApproval) {
        try { assertWholeResultShape(initial.managerApproval.approval, snapshot.columns, rawRows); }
        catch (error) { if (error instanceof WholeResultApprovalError) throw new QuerySourceError(error.code, 409); throw error; }
        await current();
        if(initial.managerPublicDisplay){
          const decisionId=initial.managerPublicDisplay.decisionId;
          if(!decisionId||!deps.auditManagerPublicPage)throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);
          let auditId:number;
          try{auditId=await deps.auditManagerPublicPage({dashboardId:id,queryId:query.id,datasetId:dataset.id,sourceKey:key,deviceId:subject.deviceId,userId:subject.userId,page:input.page,rowCount:rawRows.length,decisionId});}
          catch{throw new QuerySourceError("QUERY_SOURCE_PUBLIC_AUDIT_REQUIRED",503);}
          if(!Number.isSafeInteger(auditId)||auditId<=0)throw new QuerySourceError("QUERY_SOURCE_PUBLIC_AUDIT_REQUIRED",503);
          await current();
        }
        if (!getDashboardPageSnapshot(snapshot.id, ownerId, id)) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
        return { deliveredAtUtc:new Date().toISOString(), sourceKey: key, modeVersion, query: { id: query.id, code: query.code, name: query.name }, refreshSeconds: binding.refreshSeconds, pageSeconds: binding.pageSeconds,
          pageSize: binding.pageSize, page: input.page, totalPages, totalRows: snapshot.rows.length,
          snapshotId: snapshot.id, snapshotExpiresAt: snapshot.createdAt + snapshot.ttlMs, disclosureId: null,
          result: { columns: snapshot.columns, rows: rawRows, ...(subject.context==="admin-preview"?{rowCount:rawRows.length,elapsedMs:snapshot.executionMs??null,truncated:snapshot.truncated??null}:{}) } };
      }
      const masks = initial.publicDisplay
        ? resolveDatasetPublicDisplayMasks(sensitivity, initial.publicDisplay.policy, snapshot.columns.map(c=>c.name))
        : Object.fromEntries(sensitivity.columns.filter(r=>snapshot!.columns.some(c=>c.name.toUpperCase()===r.columnName.toUpperCase())).map(r=>[r.columnName,r.deviceMaskMode]));
      const columns = snapshot.columns.filter(c => resolveDeviceColumnMask(c.name, masks) !== "OMIT");
      if(initial.publicDisplay&&!columns.length)throw new QuerySourceError("QUERY_SOURCE_PUBLIC_POLICY_REQUIRED",403);
      const rows = maskDeviceRows(rawRows, masks, sensitivity.columns);
      // Cached and fresh pages must still match immediately before disclosure audit,
      // as well as after SQL and after the mandatory audit below.
      await current();
      let disclosureId: number | null;
      try {
        disclosureId = await deps.audit({ datasetId: dataset.id, queryDefinitionId: query.id,
          userId: subject.deviceId === undefined ? subject.userId : null, dashboardDeviceId: subject.deviceId,
          sourceScope: snapshot.sourceScope, deliveryType: "PAGE", pageNumber: input.page,
          masked: true, rows: rawRows });
      } catch (error) { const safe = dashboardSecurityFailure(error); throw new QuerySourceError(safe?.code ?? "PATIENT_AUDIT_FAILED", safe?.status ?? 503); }
      // Null receipt is expected when the Dataset has no enabled patient audit.
      // Only an enabled patient-audit contract requires a durable disclosure ID.
      if (rawRows.length && disclosureId === null &&
        (await (deps.getPatientAuditConfig ?? getDatasetPatientAuditConfig)(dataset.id))?.isEnabled)
        throw new QuerySourceError("PATIENT_AUDIT_NOT_CONFIGURED", 503);
      await current();
      if (!getDashboardPageSnapshot(snapshot.id, ownerId, id)) throw new QuerySourceError("DASHBOARD_SNAPSHOT_EXPIRED");
      return { deliveredAtUtc:new Date().toISOString(), sourceKey: key, modeVersion, query: { id: query.id, code: query.code, name: query.name }, refreshSeconds: binding.refreshSeconds, pageSeconds: binding.pageSeconds,
        pageSize: binding.pageSize, page: input.page, totalPages, totalRows: snapshot.rows.length,
        snapshotId: snapshot.id, snapshotExpiresAt: snapshot.createdAt + snapshot.ttlMs, disclosureId, result: { columns, rows, ...(subject.context==="admin-preview"?{rowCount:rows.length,elapsedMs:snapshot.executionMs??null,truncated:snapshot.truncated??null}:{}) } };
    },
  };
}
