import sql from "mssql";
import { getPlatformDbPool } from "../../config/database.js";
import { decodeDatasetApprovalRevision } from "./datasetManagementApproval.revision.js";
import { QueryDeliveryError } from "../queryDefinition/queryDelivery.js";
import { z } from "zod";

/**
 * Administrator-only design preview evidence. This is not a legacy confirmed
 * sensitivity policy and must never be used for ordinary Query, export, PIN,
 * hierarchy, CHART or public/device delivery. No patient data is read here.
 */
export type ManagerDesignPreviewSnapshot = Readonly<{
  datasetId: number;
  definitionVersion: string;
  sensitivityVersion: "0";
  patientAuditVersion: "0";
  policy: null;
  patientAudit: Readonly<{ configured: false; enabled: false; patientKeyColumn: null }>;
  managerApproval: Readonly<{ decisionId: string; approvedBy: string; dataSourceId: number; sourceConfigurationVersion: string; approvedDefinitionVersion?: string }>;
}>;

const versionSchema=z.string().regex(/^[0-9a-f]{16}$/);
const decisionSchema=z.string().regex(/^[1-9][0-9]{0,18}$/);
export const operationalRevisionEvent="DATASET_OPERATIONAL_REVISION";
const operationalProofSchema=z.object({
 approvalDecisionId:decisionSchema,approvedDefinitionVersion:versionSchema,previousDefinitionVersion:versionSchema,definitionVersion:versionSchema,
 dataSourceId:z.number().int().positive().safe(),sourceConfigurationVersion:versionSchema,
 previousMaxRows:z.number().int().positive(),maxRows:z.number().int().positive()
}).strict().refine(p=>p.approvedDefinitionVersion<=p.previousDefinitionVersion&&p.previousDefinitionVersion<p.definitionVersion&&p.maxRows<=p.previousMaxRows);
type OperationalAnchor={approvalDecisionId:string;approvedDefinitionVersion:string;dataSourceId:number;sourceConfigurationVersion:string};
export function matchesOperationalRevisionProof(value:unknown,anchor:OperationalAnchor,version:string,currentMaxRows?:number){
 const parsed=operationalProofSchema.safeParse(value);
 return parsed.success&&parsed.data.definitionVersion===version&&parsed.data.approvalDecisionId===anchor.approvalDecisionId&&
  parsed.data.approvedDefinitionVersion===anchor.approvedDefinitionVersion&&parsed.data.dataSourceId===anchor.dataSourceId&&
  parsed.data.sourceConfigurationVersion===anchor.sourceConfigurationVersion&&(currentMaxRows===undefined||parsed.data.maxRows===currentMaxRows);
}
async function hasOperationalRevisionProof(datasetId:number,anchor:OperationalAnchor,version:string,tx:sql.Transaction,currentMaxRows?:number){
 const rows=(await new sql.Request(tx).input("datasetId",sql.BigInt,datasetId).input("approvalDecisionId",sql.NVarChar(20),anchor.approvalDecisionId)
  .input("version",sql.NVarChar(16),version).query(`
   SELECT TOP (2) CONVERT(varchar(20),a.UserId) AS ActorId,a.ParametersJson
   FROM (
    SELECT Id,UserId,ParametersJson FROM uqp.AuditLog WITH(HOLDLOCK)
      WHERE DatasetId=@datasetId AND Status='SUCCESS' AND EventType='DATASET_OPERATIONAL_REVISION' AND Id>CONVERT(bigint,@approvalDecisionId)
    UNION ALL
    SELECT Id,UserId,ParametersJson FROM uqp.AuditLogArchive WITH(HOLDLOCK)
      WHERE DatasetId=@datasetId AND Status='SUCCESS' AND EventType='DATASET_OPERATIONAL_REVISION' AND Id>CONVERT(bigint,@approvalDecisionId)
   ) a WHERE JSON_VALUE(CASE WHEN ISJSON(a.ParametersJson)=1 THEN a.ParametersJson ELSE N'{}' END,'$.definitionVersion')=@version
   ORDER BY a.Id DESC`)).recordset;
 if(rows.length!==1||!decisionSchema.safeParse(rows[0]?.ActorId).success)return false;
 try{return matchesOperationalRevisionProof(JSON.parse(String(rows[0].ParametersJson)),anchor,version,currentMaxRows);}catch{return false;}
}
/** The current snapshot has already proved the live approval. Earlier Query
 * receipts may refer only to that same approval or a proven non-expanding
 * operational revision under it. No receipt or public policy is rewritten. */
export async function assertManagerApprovedDefinitionVersion(current:ManagerDesignPreviewSnapshot,version:unknown,tx:sql.Transaction):Promise<string>{
 const requested=versionSchema.safeParse(version);
 if(!requested.success)throw new QueryDeliveryError("WHOLE_RESULT_APPROVAL_STALE");
 if(requested.data===current.definitionVersion)return requested.data;
 const anchorVersion=current.managerApproval.approvedDefinitionVersion;
 if(anchorVersion&&requested.data>=anchorVersion&&requested.data<current.definitionVersion&&
  (requested.data===anchorVersion||await hasOperationalRevisionProof(current.datasetId,{
   approvalDecisionId:current.managerApproval.decisionId,approvedDefinitionVersion:anchorVersion,dataSourceId:current.managerApproval.dataSourceId,
   sourceConfigurationVersion:current.managerApproval.sourceConfigurationVersion},requested.data,tx)))return requested.data;
 throw new QueryDeliveryError("WHOLE_RESULT_APPROVAL_STALE");
}
export async function readManagerDesignPreviewApproval(datasetId: number,
  existingTransaction?: sql.Transaction): Promise<ManagerDesignPreviewSnapshot> {
  let tx = existingTransaction;
  let own = false;
  try {
    if (!tx) {
      const pool = await getPlatformDbPool();
      if (!pool) throw new QueryDeliveryError("MANAGER_PREVIEW_APPROVAL_UNAVAILABLE", 503);
      tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      own = true;
    }
    const request = () => new sql.Request(tx!).input("datasetId", sql.BigInt, datasetId);
    const definition = await request().query(`
      SELECT d.Id, d.DataSourceId, d.MaxRows, d.DefinitionRowVersion, s.ConfigurationRowVersion,
        CASE WHEN EXISTS (SELECT 1 FROM uqp.DatasetSensitiveColumn WITH(HOLDLOCK) WHERE DatasetId=d.Id)
          OR EXISTS (SELECT 1 FROM uqp.DatasetSensitivePolicyVersion WITH(HOLDLOCK) WHERE DatasetId=d.Id)
          OR EXISTS (SELECT 1 FROM uqp.DatasetPatientAuditConfig WITH(HOLDLOCK) WHERE DatasetId=d.Id)
          THEN 1 ELSE 0 END AS HasLegacyProtection
      FROM uqp.Dataset d WITH(HOLDLOCK)
      INNER JOIN uqp.DataSource s WITH(HOLDLOCK) ON s.Id=d.DataSourceId
      WHERE d.Id=@datasetId AND d.IsActive=1 AND d.IsArchived=0 AND s.IsActive=1
    `);
    const row = definition.recordset[0];
    if (definition.recordset.length !== 1 || Number(row.Id) !== datasetId)
      throw new QueryDeliveryError("DATASET_NOT_AVAILABLE");
    if (row.HasLegacyProtection !== 0 && row.HasLegacyProtection !== false)
      throw new QueryDeliveryError("MANAGER_PREVIEW_LEGACY_PROTECTION_REQUIRED");
    const definitionVersion = decodeDatasetApprovalRevision(row.DefinitionRowVersion);
    const sourceConfigurationVersion = decodeDatasetApprovalRevision(row.ConfigurationRowVersion);
    const dataSourceId = Number(row.DataSourceId);
    if (!definitionVersion || !sourceConfigurationVersion || !Number.isSafeInteger(dataSourceId) || dataSourceId < 1)
      throw new QueryDeliveryError("MANAGER_PREVIEW_APPROVAL_UNAVAILABLE", 503);

    // Reuse the durable approval decision already written by the manager API.
    // No additional per-column configuration or disclosure decision is created.
    const decisions = await request().query(`
      SELECT TOP (1) CONVERT(varchar(20),a.Id) AS DecisionId,
        CONVERT(varchar(20),a.UserId) AS ApprovedBy,a.EventType,a.ParametersJson
      FROM (
        SELECT Id,UserId,EventType,ParametersJson FROM uqp.AuditLog WITH(HOLDLOCK)
          WHERE DatasetId=@datasetId AND Status='SUCCESS' AND EventType IN ('DATASET_USAGE_APPROVED','DATASET_USAGE_REVOKED')
        UNION ALL
        SELECT Id,UserId,EventType,ParametersJson FROM uqp.AuditLogArchive WITH(HOLDLOCK)
          WHERE DatasetId=@datasetId AND Status='SUCCESS' AND EventType IN ('DATASET_USAGE_APPROVED','DATASET_USAGE_REVOKED')
      ) a ORDER BY a.Id DESC
    `);
    const decision = decisions.recordset[0];
    let evidence: unknown;
    try { evidence = JSON.parse(String(decision?.ParametersJson)); } catch { /* missing or malformed */ }
    const e = evidence && typeof evidence === "object" ? evidence as Record<string, unknown> : null;
    if (decisions.recordset.length !== 1 || decision.EventType !== "DATASET_USAGE_APPROVED" ||
        !/^[1-9][0-9]{0,18}$/u.test(String(decision.DecisionId)) ||
        !/^[1-9][0-9]{0,18}$/u.test(String(decision.ApprovedBy)) ||
        e?.approved !== true || !versionSchema.safeParse(e.definitionVersion).success ||
        e.dataSourceId !== dataSourceId || e.sourceConfigurationVersion !== sourceConfigurationVersion) {
      throw new QueryDeliveryError("MANAGER_PREVIEW_APPROVAL_REQUIRED");
    }
    const approvedDefinitionVersion=String(e!.definitionVersion);
    if(approvedDefinitionVersion!==definitionVersion){
      if(approvedDefinitionVersion>=definitionVersion||!Number.isSafeInteger(Number(row.MaxRows))||
        !await hasOperationalRevisionProof(datasetId,{approvalDecisionId:String(decision.DecisionId),approvedDefinitionVersion,dataSourceId,sourceConfigurationVersion},definitionVersion,tx,Number(row.MaxRows)))
        throw new QueryDeliveryError("MANAGER_PREVIEW_APPROVAL_REQUIRED");
    }
    const result: ManagerDesignPreviewSnapshot = {
      datasetId, definitionVersion, sensitivityVersion: "0", patientAuditVersion: "0", policy: null,
      patientAudit: { configured: false, enabled: false, patientKeyColumn: null },
      managerApproval: { decisionId: String(decision.DecisionId), approvedBy: String(decision.ApprovedBy),
        dataSourceId, sourceConfigurationVersion, ...(approvedDefinitionVersion!==definitionVersion?{approvedDefinitionVersion}:{}) },
    };
    if (own) await tx.commit();
    return result;
  } catch (error) {
    if (own && tx) try { await tx.rollback(); } catch { /* never claim success */ }
    if (error instanceof QueryDeliveryError) throw error;
    throw new QueryDeliveryError("MANAGER_PREVIEW_APPROVAL_UNAVAILABLE", 503);
  }
}
