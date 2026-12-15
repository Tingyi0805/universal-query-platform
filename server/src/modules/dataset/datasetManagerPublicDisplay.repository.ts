import sql from "mssql";
import {createHash} from "node:crypto";
import {z} from "zod";
import {getPlatformDbPool} from "../../config/database.js";
import {writeAuditEvent} from "../audit/audit.repository.js";
import {getEffectiveQueryAccess} from "../queryDefinition/queryDefinition.repository.js";
import {readWholeQueryApproval} from "../queryDefinition/queryManagerApprovedDelivery.js";
import {QueryDeliveryError,type RuntimeIdentity} from "../queryDefinition/queryDelivery.js";
import {readManagerDesignPreviewApproval} from "./datasetManagerDesignPreview.repository.js";
import {listDatasetColumns} from "./column.repository.js";
import {listDatasetParameters} from "./parameter.repository.js";
import {requireDisplaySchema,DatasetDisplayError} from "./datasetDisplaySchema.js";

const scope="PUBLIC_NON_IDENTIFYING_SQL_V1" as const;
const approvedEvent="DATASET_MANAGER_PUBLIC_DISPLAY_APPROVED",revokedEvent="DATASET_MANAGER_PUBLIC_DISPLAY_REVOKED";
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const exactId=z.string().regex(/^[1-9][0-9]{0,18}$/);
const decisionSchema=z.object({scope:z.literal(scope),approved:z.boolean(),fingerprint:digest,requestId:z.string().uuid(),confirmedNonIdentifying:z.boolean()}).strict().refine(d=>d.approved===d.confirmedNonIdentifying);
type Actor=(tx:sql.Transaction)=>Promise<RuntimeIdentity>;
export type ManagerPublicCandidate={fingerprint:string;columns:string[];queryIds:number[];queryProofs:Record<string,string>};
export type ManagerPublicDisplayState=ManagerPublicCandidate&{status:"APPROVED"|"UNAPPROVED"|"STALE";decisionId:string|null};
type Receipt=Awaited<ReturnType<typeof readWholeQueryApproval>>;
export const managerPublicReceiptDigest=(receipt:Receipt)=>createHash("sha256").update(JSON.stringify(receipt)).digest("hex");
const fail=(code="MANAGER_PUBLIC_DISPLAY_NOT_READY",status=409):never=>{throw new QueryDeliveryError(code,status);};

/** The manager's internal receipt is NOT public authority. This candidate only
 * identifies exactly which source output is awaiting a separate public review. */
export function buildManagerPublicCandidate(input:{
 dataset:Awaited<ReturnType<typeof readManagerDesignPreviewApproval>>;
 columns:Awaited<ReturnType<typeof listDatasetColumns>>;
 parameters:unknown;
 queries:{id:number;receipt:Receipt}[];
}):ManagerPublicCandidate{
 const {dataset,columns,queries}=input;
 const names=columns.map(c=>c.name);
 if(!names.length||names.length>128||new Set(names.map(n=>n.toUpperCase())).size!==names.length||
   columns.some((c,i)=>typeof c.name!=="string"||!c.name.trim()||c.name.trim()!==c.name||c.name.length>256||/[\x00-\x1f\x7f]/u.test(c.name)||c.ordinal!==i||!c.dataType)||
   !queries.length||queries.length>128||new Set(queries.map(q=>q.id)).size!==queries.length||
   queries.some(q=>!Number.isSafeInteger(q.id)||q.id<1||q.receipt.approval.datasetId!==dataset.datasetId||
     q.receipt.approval.dataSourceId!==dataset.managerApproval.dataSourceId||q.receipt.approval.sourceConfigurationVersion!==dataset.managerApproval.sourceConfigurationVersion||
     q.receipt.datasetDecisionId!==dataset.managerApproval.decisionId||JSON.stringify(q.receipt.approval.columns)!==JSON.stringify(names)))return fail();
 return {fingerprint:createHash("sha256").update(JSON.stringify([scope,dataset,columns,input.parameters,queries])).digest("hex"),columns:names,queryIds:queries.map(q=>q.id),queryProofs:Object.fromEntries(queries.map(q=>[String(q.id),managerPublicReceiptDigest(q.receipt)]))};
}
export function evaluateManagerPublicDecision(candidate:ManagerPublicCandidate,row?:{DecisionId:unknown;ActorId:unknown;EventType:unknown;ParametersJson:unknown}):ManagerPublicDisplayState{
 if(!row)return {...candidate,status:"UNAPPROVED",decisionId:null};
 let parsed:ReturnType<typeof decisionSchema.safeParse>;
 try{parsed=decisionSchema.safeParse(JSON.parse(String(row.ParametersJson)));}catch{return fail("MANAGER_PUBLIC_DISPLAY_EVIDENCE_INVALID",503);}
 if(!parsed.success||!exactId.safeParse(row.DecisionId).success||!exactId.safeParse(row.ActorId).success||
    row.EventType!==(parsed.data.approved?approvedEvent:revokedEvent))return fail("MANAGER_PUBLIC_DISPLAY_EVIDENCE_INVALID",503);
 const status=!parsed.data.approved?"UNAPPROVED":parsed.data.fingerprint===candidate.fingerprint?"APPROVED":"STALE";
 return {...candidate,status,decisionId:String(row.DecisionId)};
}
async function read(tx:sql.Transaction,id:number,actor?:Actor):Promise<ManagerPublicDisplayState>{
 // Require the installed public-display schema even though the new public
 // decision is stored in the existing durable configuration audit ledger.
 await requireDisplaySchema(new sql.Request(tx));
 const dataset=await readManagerDesignPreviewApproval(id,tx); // denies ANY existing patient/legacy rules
 const request=()=>new sql.Request(tx).input("id",sql.BigInt,id);
 const active=actor?await actor(tx):null;
 if(active&&(active.pinSession||!["MANAGE_USERS","DESIGN_QUERY","EXECUTE_QUERY"].every(p=>active.permissions.includes(p))))return fail("FORBIDDEN",403);
 const rows=(await request().query("SELECT Id FROM uqp.QueryDefinition WITH(HOLDLOCK) WHERE DatasetId=@id AND IsPublished=1 AND IsActive=1 AND IsArchived=0 ORDER BY Id")).recordset;
 if(!rows.length||rows.length>128)return fail();
 const queries:{id:number;receipt:Receipt}[]=[];
 for(const row of rows){
  const q=Number(row.Id);if(!Number.isSafeInteger(q)||q<1)return fail();
  if(active){const access=await getEffectiveQueryAccess(active.userId,q,tx,false);if(!access?.canView||!access.canExecute)return fail("DATASET_DISPLAY_DATASET_FORBIDDEN",403);}
  queries.push({id:q,receipt:await readWholeQueryApproval(q,id,tx)});
 }
 const candidate=buildManagerPublicCandidate({dataset,columns:await listDatasetColumns(id,tx),parameters:await listDatasetParameters(id,tx),queries});
 const decisions=(await request().query(`SELECT TOP (1) CONVERT(varchar(20),a.Id) DecisionId,CONVERT(varchar(20),a.UserId) ActorId,a.EventType,a.ParametersJson
 FROM (SELECT Id,UserId,EventType,ParametersJson FROM uqp.AuditLog WITH(HOLDLOCK) WHERE DatasetId=@id AND Status='SUCCESS' AND EventType IN ('DATASET_MANAGER_PUBLIC_DISPLAY_APPROVED','DATASET_MANAGER_PUBLIC_DISPLAY_REVOKED')
 UNION ALL SELECT Id,UserId,EventType,ParametersJson FROM uqp.AuditLogArchive WITH(HOLDLOCK) WHERE DatasetId=@id AND Status='SUCCESS' AND EventType IN ('DATASET_MANAGER_PUBLIC_DISPLAY_APPROVED','DATASET_MANAGER_PUBLIC_DISPLAY_REVOKED')) a ORDER BY a.Id DESC`)).recordset;
 return evaluateManagerPublicDecision(candidate,decisions[0]);
}
async function transaction<T>(work:(tx:sql.Transaction)=>Promise<T>){
 const pool=await getPlatformDbPool();if(!pool)return fail("MANAGER_PUBLIC_DISPLAY_UNAVAILABLE",503);
 const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await work(tx);await tx.commit();return result;}
 catch(e){try{await tx.rollback();}catch{}if(e instanceof QueryDeliveryError||e instanceof DatasetDisplayError)throw e;return fail("MANAGER_PUBLIC_DISPLAY_UNAVAILABLE",503);}
}
export const managerPublicDisplayRepository={
 getInTransaction:read,
 get:(id:number,actor?:Actor)=>transaction(tx=>read(tx,id,actor)),
 save:(id:number,actor:Actor,input:{approve:boolean;confirmedNonIdentifying:boolean;expectedFingerprint:string;expectedDecisionId:string|null;requestId:string})=>transaction(async tx=>{
  const first=await actor(tx);
  if(first.pinSession||!["MANAGE_USERS","DESIGN_QUERY","EXECUTE_QUERY"].every(p=>first.permissions.includes(p)))return fail("FORBIDDEN",403);
  // Lock the parent before collecting the candidate and latest decision. Both
  // approval and revocation use the same lock and the same CAS.
  const locked=(await new sql.Request(tx).input("id",sql.BigInt,id).query("SELECT Id FROM uqp.Dataset WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id")).recordset;
  if(locked.length!==1)return fail();
  const before=await read(tx,id,actor);
  if(before.fingerprint!==input.expectedFingerprint||before.decisionId!==input.expectedDecisionId)return fail("MANAGER_PUBLIC_DISPLAY_VERSION_CONFLICT");
  const parsed=decisionSchema.safeParse({scope,approved:input.approve,fingerprint:before.fingerprint,requestId:input.requestId,confirmedNonIdentifying:input.confirmedNonIdentifying});
  if(!parsed.success)return fail("MANAGER_PUBLIC_DISPLAY_CONFIRMATION_REQUIRED",400);
  const audit=await writeAuditEvent({eventType:input.approve?approvedEvent:revokedEvent,userId:first.userId,datasetId:id,parameters:parsed.data},tx);
  if(!Number.isSafeInteger(audit)||audit<=0)return fail("MANAGER_PUBLIC_DISPLAY_AUDIT_REQUIRED",503);
  const after=await read(tx,id,actor),last=await actor(tx);
  if(first.userId!==last.userId||first.tokenVersion!==last.tokenVersion||last.pinSession||
     !["MANAGE_USERS","DESIGN_QUERY","EXECUTE_QUERY"].every(p=>last.permissions.includes(p))||
     after.fingerprint!==before.fingerprint||after.decisionId!==String(audit)||after.status!==(input.approve?"APPROVED":"UNAPPROVED"))return fail("MANAGER_PUBLIC_DISPLAY_VERSION_CONFLICT");
  return after;
 })
};
