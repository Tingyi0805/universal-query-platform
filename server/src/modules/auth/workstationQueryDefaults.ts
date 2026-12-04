import sql from "mssql";
import { getPlatformDbPool } from "../../config/database.js";
import { QueryDeliveryError } from "../queryDefinition/queryDelivery.js";
import {deviceIdleSecondsSchema,readDeviceIdleOverride,writeDeviceIdleOverride} from "./workstationSessionPolicy.repository.js";
import {devicePagePolicySchema,inheritPagePolicy,readDevicePagePolicy,writeDevicePagePolicy,type DevicePagePolicy} from "./workstationPagePolicy.js";

import {deviceRefreshSchema,defaultRefresh,resolveRefresh,readDeviceRefresh,readPersonalRefresh,writeDeviceRefresh,writePersonalRefresh,type DeviceRefresh,type RefreshSeconds} from "./workstationRefreshPolicy.js";
import {deviceFullscreenSchema,defaultFullscreen,resolveFullscreen,readDeviceFullscreen,readPersonalFullscreen,writeDeviceFullscreen,writePersonalFullscreen,type DeviceFullscreen,type FullscreenValue} from "./workstationFullscreenPolicy.js";
export const defaultModes=["PERSONAL_FIRST","DEVICE_FIRST","FIXED"] as const;
export type DefaultMode=typeof defaultModes[number];
export const executionModes=["MANUAL","EXECUTE","HIERARCHY"] as const;
export type ExecutionMode=typeof executionModes[number];
export const fontSizes=["small","medium","large","extra-large"] as const;
export type FontSize=typeof fontSizes[number];
const font=(value:unknown):FontSize=>{
 if(value===undefined||value===null)return "medium";
 if(!fontSizes.includes(value as FontSize))throw Error("PIN_DEFAULTS_FONT_SIZE_INVALID");
 return value as FontSize;
};
export type DeviceDefault={mode:DefaultMode;queryId:number|null;revision:number;executionMode?:ExecutionMode;fontSize?:FontSize;idleSeconds?:number|null;pagePolicy?:DevicePagePolicy;refreshPolicy?:DeviceRefresh;fullscreenPolicy?:DeviceFullscreen};
export type QueryDefaults={available:boolean;device:DeviceDefault;personalQueryId:number|null;personalExecutionMode?:ExecutionMode;personalRefresh?:RefreshSeconds|null;personalFullscreen?:FullscreenValue|null};
const execution=(value:unknown):ExecutionMode=>{
 if(value===undefined||value===null)return "MANUAL";
 if(!executionModes.includes(value as ExecutionMode))throw Error("PIN_DEFAULTS_EXECUTION_MODE_INVALID");
 return value as ExecutionMode;
};
const emptyDevice=():DeviceDefault=>({mode:"PERSONAL_FIRST",queryId:null,revision:0,executionMode:"MANUAL",fontSize:"medium"});
export const emptyQueryDefaults=():QueryDefaults=>({available:false,device:emptyDevice(),personalQueryId:null,personalExecutionMode:"MANUAL"});
const id=(value:unknown):number|null=>{
 if(value===null||value===undefined)return null;
 const n=Number(value);if(!Number.isSafeInteger(n)||n<=0)throw Error("PIN_DEFAULTS_SCHEMA_INVALID");return n;
};
export function resolveQueryDefault(prefs:QueryDefaults,eligibleIds:number[]){
 const allowed=(candidate:number|null)=>candidate!==null&&eligibleIds.includes(candidate)?candidate:null;
 const personal=allowed(prefs.personalQueryId),device=allowed(prefs.device.queryId);
 const fromDevice=prefs.device.mode==="FIXED"||(prefs.device.mode==="DEVICE_FIRST"?device!==null:personal===null);
 const defaultQueryId=fromDevice?device:personal;
 const personalExecutionMode=personal===null?"MANUAL":execution(prefs.personalExecutionMode);
 return {available:prefs.available,mode:prefs.device.mode,personalQueryId:personal,personalExecutionMode,
  fullscreen:resolveFullscreen(prefs.device.fullscreenPolicy??defaultFullscreen,prefs.personalFullscreen??null),refresh:resolveRefresh(prefs.device.refreshPolicy??defaultRefresh,prefs.personalRefresh??null),deviceFontSize:font(prefs.device.fontSize),devicePagePolicy:devicePagePolicySchema.parse(prefs.device.pagePolicy??inheritPagePolicy),defaultQueryId,defaultExecutionMode:defaultQueryId===null?"MANUAL":fromDevice?execution(prefs.device.executionMode):personalExecutionMode};
}
export function assertFixedQueryDefault(device:DeviceDefault,queryId:number){
 if(device.mode==="FIXED"&&device.queryId!==queryId)throw new QueryDeliveryError("PIN_FIXED_QUERY_REQUIRED",403);
}
export function createWorkstationQueryDefaults(getPool:typeof getPlatformDbPool=getPlatformDbPool){
async function pool(){const p=await getPool();if(!p)throw Error("PLATFORM_DB_NOT_CONFIGURED");return p;}
async function request(tx?:sql.Transaction){return tx?new sql.Request(tx):(await pool()).request();}
async function ready(tx?:sql.Transaction){
 const row=(await (await request(tx)).query("SELECT OBJECT_ID(N'uqp.UserPinQueryDefault',N'U') AS Personal,OBJECT_ID(N'uqp.WorkstationPinQueryDefault',N'U') AS Device,COL_LENGTH(N'uqp.UserPinQueryDefault',N'ExecutionMode') AS PersonalExecution,COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'ExecutionMode') AS DeviceExecution,COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'FontSize') AS DeviceFont")).recordset[0];
 if(!row)throw Error("PIN_DEFAULTS_SCHEMA_INVALID");
 if(Boolean(row.Personal)!==Boolean(row.Device))throw Error("PIN_DEFAULTS_SCHEMA_INVALID");
 if(row.Personal&&(Number(row.PersonalExecution)!==32||Number(row.DeviceExecution)!==32))throw Error("PIN_DEFAULTS_EXECUTION_SCHEMA_REQUIRED");
 if(row.Device&&Number(row.DeviceFont)!==32)throw Error("PIN_DEFAULTS_FONT_SCHEMA_REQUIRED");
 return Boolean(row.Personal);
}
function deviceRow(row:any):DeviceDefault{
 if(!row)return emptyDevice();
 if(!defaultModes.includes(row.PreferenceMode)||!Number.isSafeInteger(Number(row.Revision))||Number(row.Revision)<1)throw Error("PIN_DEFAULTS_SCHEMA_INVALID");
 return {mode:row.PreferenceMode,queryId:id(row.QueryDefinitionId),revision:Number(row.Revision),executionMode:execution(row.ExecutionMode),fontSize:font(row.FontSize)};
}
async function readDevice(workstationId:number,tx?:sql.Transaction):Promise<DeviceDefault>{
 if(!await ready(tx))return emptyDevice();
 return {...deviceRow((await (await request(tx)).input("station",sql.BigInt,workstationId).query(
  "SELECT CASE WHEN q.IsPublished=1 AND q.IsActive=1 AND q.IsArchived=0 AND q.ShowInPortal=1 THEN d.QueryDefinitionId ELSE NULL END AS QueryDefinitionId,d.PreferenceMode,d.Revision,d.ExecutionMode,d.FontSize FROM uqp.WorkstationPinQueryDefault d LEFT JOIN uqp.QueryDefinition q ON q.Id=d.QueryDefinitionId WHERE d.WorkstationId=@station")).recordset[0]),pagePolicy:await readDevicePagePolicy(await request(tx),workstationId),refreshPolicy:await readDeviceRefresh(await request(tx),workstationId),fullscreenPolicy:await readDeviceFullscreen(await request(tx),workstationId)};
}
async function read(workstationId:number,userId:number,tx?:sql.Transaction):Promise<QueryDefaults>{
 if(!await ready(tx))return emptyQueryDefaults();
 const rows=(await (await request(tx)).input("station",sql.BigInt,workstationId).input("user",sql.BigInt,userId).query(
  "SELECT QueryDefinitionId,PreferenceMode,Revision,ExecutionMode,FontSize FROM uqp.WorkstationPinQueryDefault WHERE WorkstationId=@station; SELECT QueryDefinitionId,ExecutionMode FROM uqp.UserPinQueryDefault WHERE UserId=@user;")).recordsets as unknown as any[][];
 return {available:true,device:{...deviceRow(rows[0]?.[0]),pagePolicy:await readDevicePagePolicy(await request(tx),workstationId),refreshPolicy:await readDeviceRefresh(await request(tx),workstationId),fullscreenPolicy:await readDeviceFullscreen(await request(tx),workstationId)},personalQueryId:id(rows[1]?.[0]?.QueryDefinitionId),personalExecutionMode:execution(rows[1]?.[0]?.ExecutionMode),personalRefresh:await readPersonalRefresh(await request(tx),userId),personalFullscreen:await readPersonalFullscreen(await request(tx),userId)};
}
async function transaction<T>(work:(tx:sql.Transaction)=>Promise<T>):Promise<T>{
 const tx=new sql.Transaction(await pool());await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await work(tx);await tx.commit();return result;}
 catch(error){await tx.rollback().catch(()=>{});throw error;}
}
async function requireSchema(tx:sql.Transaction){if(!await ready(tx))throw Error("PIN_DEFAULTS_SCHEMA_REQUIRED");}
async function savePersonal(userId:number,queryId:number|null,validate:(tx:sql.Transaction)=>Promise<void>,executionMode:ExecutionMode="MANUAL"){
 return transaction(async tx=>{
  await requireSchema(tx);await validate(tx);
  const req=(await request(tx)).input("user",sql.BigInt,userId).input("query",sql.BigInt,queryId).input("execution",sql.NVarChar(16),queryId===null?"MANUAL":execution(executionMode));
  await req.query(`
   IF @query IS NULL DELETE FROM uqp.UserPinQueryDefault WHERE UserId=@user;
   ELSE IF EXISTS(SELECT 1 FROM uqp.UserPinQueryDefault WITH(UPDLOCK,HOLDLOCK) WHERE UserId=@user)
     UPDATE uqp.UserPinQueryDefault SET QueryDefinitionId=@query,ExecutionMode=@execution,UpdatedAtUtc=SYSUTCDATETIME() WHERE UserId=@user;
   ELSE INSERT INTO uqp.UserPinQueryDefault(UserId,QueryDefinitionId,ExecutionMode) VALUES(@user,@query,@execution);`);
  await validate(tx);
 });
}
async function saveRefresh(workstationId:number,userId:number,seconds:RefreshSeconds|null,validate:(tx:sql.Transaction)=>Promise<void>){
 return transaction(async tx=>{
  await requireSchema(tx);await validate(tx);
  const device=await readDeviceRefresh(await request(tx),workstationId);
  if(device.mode==="FIXED")throw new QueryDeliveryError("PIN_REFRESH_FIXED",403);
  await writePersonalRefresh(await request(tx),userId,seconds);
  await validate(tx);
  return resolveRefresh(device,seconds);
 });
}
async function saveFullscreen(workstationId:number,userId:number,enabled:FullscreenValue|null,validate:(tx:sql.Transaction)=>Promise<void>){
 return transaction(async tx=>{
  await requireSchema(tx);await validate(tx);
  const device=await readDeviceFullscreen(await request(tx),workstationId);
  if(device.mode==="FIXED")throw new QueryDeliveryError("PIN_FULLSCREEN_FIXED",403);
  await writePersonalFullscreen(await request(tx),userId,enabled);
  await validate(tx);
  return resolveFullscreen(device,enabled);
 });
}
async function requireAdmin(actor:number,tx?:sql.Transaction){
 const result=await (await request(tx)).input("actor",sql.BigInt,actor).query(`
 SELECT u.Id FROM uqp.AppUser u WHERE u.Id=@actor AND u.IsActive=1 AND EXISTS(
  SELECT 1 FROM uqp.UserRole ur JOIN uqp.Role r ON r.Id=ur.RoleId
  WHERE ur.UserId=u.Id AND r.Code=N'SYSTEM_ADMIN' AND r.IsActive=1)`);
 if(result.recordset.length!==1)throw Error("WORKSTATION_PIN_ADMIN_REQUIRED");
}
async function adminRead(workstationId:number,actor:number){
 await requireAdmin(actor);
 if(!await ready())return {available:false,device:emptyDevice(),queries:[]};
 const result=await (await request()).input("station",sql.BigInt,workstationId).query(`
 SELECT Id FROM uqp.SharedWorkstation WHERE Id=@station AND PurposeCode=N'SHARED_QUERY' AND RetiredAtUtc IS NULL;
 SELECT Id,Code,Name FROM uqp.QueryDefinition WHERE IsPublished=1 AND IsActive=1 AND IsArchived=0 AND ShowInPortal=1 ORDER BY Name,Id;`);
 const sets=result.recordsets as unknown as any[][];
 if(sets[0]?.length!==1)throw Error("WORKSTATION_NOT_FOUND");
 const queries=(sets[1]??[]).map(q=>({id:id(q.Id)!,code:String(q.Code),name:String(q.Name)}));
 return {available:true,device:{...await readDevice(workstationId),idleSeconds:await readDeviceIdleOverride(await request(),workstationId)},queries};
}
async function adminSave(workstationId:number,actor:number,input:{mode:DefaultMode;queryId:number|null;expectedRevision:number;executionMode?:ExecutionMode;fontSize?:FontSize;idleSeconds?:number|null;pagePolicy?:DevicePagePolicy;refreshPolicy?:DeviceRefresh;fullscreenPolicy?:DeviceFullscreen}){
 return transaction(async tx=>{
  await requireSchema(tx);
  await (await request(tx)).query(`DECLARE @lock INT;
    EXEC @lock=sys.sp_getapplock @Resource='uqp.workstation.config',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
    IF @lock<0 THROW 51931,'WORKSTATION_CONFIG_BUSY',1;`);
  await requireAdmin(actor,tx);
  const station=await (await request(tx)).input("station",sql.BigInt,workstationId).query(
   "SELECT Id FROM uqp.SharedWorkstation WITH(UPDLOCK,HOLDLOCK) WHERE Id=@station AND PurposeCode=N'SHARED_QUERY' AND RetiredAtUtc IS NULL");
  if(station.recordset.length!==1)throw Error("WORKSTATION_NOT_FOUND");
  const before=await readDevice(workstationId,tx);
  if(before.revision!==input.expectedRevision||before.revision>=2147483647)throw Error("PIN_DEFAULTS_REVISION_STALE");
  if(!defaultModes.includes(input.mode)||(input.mode==="FIXED"&&input.queryId===null))throw Error("PIN_DEFAULTS_QUERY_INVALID");
  if(input.queryId!==null){
   const q=await (await request(tx)).input("query",sql.BigInt,input.queryId).query(
    "SELECT Id FROM uqp.QueryDefinition WITH(HOLDLOCK) WHERE Id=@query AND IsPublished=1 AND IsActive=1 AND IsArchived=0 AND ShowInPortal=1");
   if(q.recordset.length!==1)throw Error("PIN_DEFAULTS_QUERY_INVALID");
  }
  const previousIdle=await readDeviceIdleOverride(await request(tx),workstationId);
  const idleSeconds=input.idleSeconds===undefined?previousIdle:deviceIdleSecondsSchema.parse(input.idleSeconds);
  const previousPagePolicy=before.pagePolicy??inheritPagePolicy;
  const pagePolicy=devicePagePolicySchema.parse(input.pagePolicy??previousPagePolicy);
  const previousRefreshPolicy=before.refreshPolicy??defaultRefresh;
  const refreshPolicy=deviceRefreshSchema.parse(input.refreshPolicy??previousRefreshPolicy);
  const previousFullscreenPolicy=before.fullscreenPolicy??defaultFullscreen;
  const fullscreenPolicy=deviceFullscreenSchema.parse(input.fullscreenPolicy??previousFullscreenPolicy);
  const next=before.revision+1,executionMode=input.queryId===null?"MANUAL":execution(input.executionMode),fontSize=font(input.fontSize??before.fontSize);
  await (await request(tx)).input("station",sql.BigInt,workstationId).input("query",sql.BigInt,input.queryId)
   .input("mode",sql.NVarChar(20),input.mode).input("revision",sql.Int,next).input("execution",sql.NVarChar(16),executionMode).input("font",sql.NVarChar(16),fontSize).query(`
    IF EXISTS(SELECT 1 FROM uqp.WorkstationPinQueryDefault WITH(UPDLOCK,HOLDLOCK) WHERE WorkstationId=@station)
      UPDATE uqp.WorkstationPinQueryDefault SET QueryDefinitionId=@query,PreferenceMode=@mode,Revision=@revision,ExecutionMode=@execution,FontSize=@font,UpdatedAtUtc=SYSUTCDATETIME() WHERE WorkstationId=@station;
    ELSE INSERT INTO uqp.WorkstationPinQueryDefault(WorkstationId,QueryDefinitionId,PreferenceMode,Revision,ExecutionMode,FontSize) VALUES(@station,@query,@mode,@revision,@execution,@font);`);
  if(idleSeconds!==previousIdle)await writeDeviceIdleOverride(await request(tx),workstationId,idleSeconds);
  if(JSON.stringify(pagePolicy)!==JSON.stringify(previousPagePolicy))await writeDevicePagePolicy(await request(tx),workstationId,pagePolicy);
  if(JSON.stringify(refreshPolicy)!==JSON.stringify(previousRefreshPolicy))await writeDeviceRefresh(await request(tx),workstationId,refreshPolicy);
  if(JSON.stringify(fullscreenPolicy)!==JSON.stringify(previousFullscreenPolicy))await writeDeviceFullscreen(await request(tx),workstationId,fullscreenPolicy);
  await (await request(tx)).input("actor",sql.BigInt,actor).input("details",sql.NVarChar(sql.MAX),JSON.stringify({workstationId,...input,executionMode,fontSize,idleSeconds,previousIdle,pagePolicy,previousPagePolicy,refreshPolicy,previousRefreshPolicy,fullscreenPolicy,previousFullscreenPolicy,revision:next})).query(`
   INSERT INTO uqp.AuditLog(EventType,EventCategory,IsImportant,UserId,Status,ParametersJson,CompletedAtUtc)
   VALUES(N'WORKSTATION_QUERY_DEFAULT_UPDATED',N'SECURITY',1,@actor,N'SUCCESS',@details,SYSUTCDATETIME());`);
  return {mode:input.mode,queryId:input.queryId,revision:next,executionMode,fontSize,idleSeconds,pagePolicy,refreshPolicy,fullscreenPolicy};
 });
}
return {read,readDevice,savePersonal,saveRefresh,saveFullscreen,adminRead,adminSave};
}
export const workstationQueryDefaults=createWorkstationQueryDefaults();
