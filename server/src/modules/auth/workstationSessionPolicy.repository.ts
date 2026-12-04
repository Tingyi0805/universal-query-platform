import sql from "mssql";
import {z} from "zod";
import {getPlatformDbPool} from "../../config/database.js";
import {writeAuditEvent} from "../audit/audit.repository.js";

export const pinSessionPolicySchema=z.object({
 idleSeconds:z.number().int().min(60).max(900),
 absoluteSeconds:z.number().int().min(300).max(28800),
}).strict().refine(p=>p.absoluteSeconds>=p.idleSeconds);
export type PinSessionPolicy=z.infer<typeof pinSessionPolicySchema>;
export const defaultPinSessionPolicy:PinSessionPolicy={idleSeconds:180,absoluteSeconds:28800};
const key="WORKSTATION_PIN_SESSION_POLICY";

export function parsePinSessionPolicy(rows:readonly {SettingValue?:unknown}[]):PinSessionPolicy{
 if(!rows.length)return {...defaultPinSessionPolicy};
 if(rows.length!==1||typeof rows[0]?.SettingValue!=="string")throw Error("PIN_SESSION_POLICY_INVALID");
 try{return pinSessionPolicySchema.parse(JSON.parse(rows[0].SettingValue));}
 catch{throw Error("PIN_SESSION_POLICY_INVALID");}
}
export const deviceIdleSecondsSchema=z.number().int().min(60).max(900).nullable();
function deviceIdleKey(workstationId:number){
 if(!Number.isSafeInteger(workstationId)||workstationId<1)throw Error("PIN_DEVICE_IDLE_INVALID");
 return "WORKSTATION_PIN_IDLE_SECONDS:"+workstationId;
}
export async function readDeviceIdleOverride(request:sql.Request,workstationId:number):Promise<number|null>{
 const rows=(await request.input("stationPolicyKey",sql.NVarChar(100),deviceIdleKey(workstationId))
  .query("SELECT SettingValue FROM uqp.SystemSetting WITH(HOLDLOCK) WHERE SettingKey=@stationPolicyKey")).recordset;
 if(!rows.length)return null;
 if(rows.length!==1||typeof rows[0]?.SettingValue!=="string"||!/^\d{2,3}$/.test(rows[0].SettingValue))throw Error("PIN_DEVICE_IDLE_INVALID");
 try{return deviceIdleSecondsSchema.parse(Number(rows[0].SettingValue));}catch{throw Error("PIN_DEVICE_IDLE_INVALID");}
}
export async function writeDeviceIdleOverride(request:sql.Request,workstationId:number,value:number|null){
 const idle=deviceIdleSecondsSchema.parse(value);
 await request.input("stationPolicyKey",sql.NVarChar(100),deviceIdleKey(workstationId))
  .input("stationPolicyValue",sql.NVarChar(1000),idle===null?null:String(idle)).input("station",sql.BigInt,workstationId).query(`
   IF @stationPolicyValue IS NULL DELETE FROM uqp.SystemSetting WHERE SettingKey=@stationPolicyKey;
   ELSE BEGIN
    UPDATE uqp.SystemSetting SET SettingValue=@stationPolicyValue,UpdatedAtUtc=SYSUTCDATETIME() WHERE SettingKey=@stationPolicyKey;
    IF @@ROWCOUNT=0 INSERT uqp.SystemSetting(SettingKey,SettingValue,Description)
      VALUES(@stationPolicyKey,@stationPolicyValue,N'工作站個別 PIN 閒置時間（秒）');
   END;
   UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME()
    WHERE WorkstationId=@station AND AuthMethod=N'PIN' AND RevokedAtUtc IS NULL;`);
}
export async function readPinSessionPolicy(request:sql.Request,workstationId?:number):Promise<PinSessionPolicy>{
 const rows=(await request.query("SELECT SettingValue FROM uqp.SystemSetting WITH(HOLDLOCK) WHERE SettingKey=N'WORKSTATION_PIN_SESSION_POLICY'")).recordset;
 const global=parsePinSessionPolicy(rows);
 if(workstationId===undefined)return global;
 const override=await readDeviceIdleOverride(request,workstationId);
 return {...global,idleSeconds:Math.min(override??global.idleSeconds,global.absoluteSeconds)};
}
export async function getPinSessionPolicy(){
 const pool=await getPlatformDbPool();if(!pool)throw Error("PLATFORM_DB_NOT_CONFIGURED");
 return readPinSessionPolicy(pool.request());
}
export async function setPinSessionPolicy(input:PinSessionPolicy,expected:PinSessionPolicy,actor:number){
 const policy=pinSessionPolicySchema.parse(input);const previous=pinSessionPolicySchema.parse(expected);
 const pool=await getPlatformDbPool();if(!pool)throw Error("PLATFORM_DB_NOT_CONFIGURED");
 const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const admins=(await new sql.Request(tx).input("actor",sql.BigInt,actor).query(`
   SELECT u.Id FROM uqp.AppUser u WITH(HOLDLOCK)
   WHERE u.Id=@actor AND u.IsActive=1 AND EXISTS(
    SELECT 1 FROM uqp.UserRole ur WITH(HOLDLOCK) JOIN uqp.Role r WITH(HOLDLOCK) ON r.Id=ur.RoleId
    WHERE ur.UserId=u.Id AND r.Code=N'SYSTEM_ADMIN' AND r.IsActive=1)
  `)).recordset;
  if(admins.length!==1)throw Error("PIN_SESSION_POLICY_ADMIN_REQUIRED");
  const rows=(await new sql.Request(tx).input("key",sql.NVarChar(100),key).query("SELECT SettingValue FROM uqp.SystemSetting WITH(UPDLOCK,HOLDLOCK) WHERE SettingKey=@key")).recordset;
  const old=parsePinSessionPolicy(rows);
  if(old.idleSeconds!==previous.idleSeconds||old.absoluteSeconds!==previous.absoluteSeconds)throw Error("PIN_SESSION_POLICY_STALE");
  if(old.idleSeconds===policy.idleSeconds&&old.absoluteSeconds===policy.absoluteSeconds){await tx.commit();return {changed:false};}
  await new sql.Request(tx).input("key",sql.NVarChar(100),key).input("value",sql.NVarChar(1000),JSON.stringify(policy)).query(`
   UPDATE uqp.SystemSetting SET SettingValue=@value,UpdatedAtUtc=SYSUTCDATETIME() WHERE SettingKey=@key;
   IF @@ROWCOUNT=0 INSERT uqp.SystemSetting(SettingKey,SettingValue,Description)
     VALUES(@key,@value,N'共用工作站 PIN Session 時間');
   UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME() WHERE AuthMethod=N'PIN' AND RevokedAtUtc IS NULL;
  `);
  const audit=await writeAuditEvent({eventType:"PIN_SESSION_POLICY_UPDATED",userId:actor,status:"SUCCESS",parameters:{previous:old,policy}},tx);
  if(!Number.isSafeInteger(audit)||audit<=0)throw Error("PIN_SESSION_POLICY_AUDIT_REQUIRED");
  await tx.commit();return {changed:true};
 }catch(error){try{await tx.rollback();}catch{}throw error;}
}
