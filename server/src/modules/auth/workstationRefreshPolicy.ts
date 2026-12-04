import sql from "mssql";
import {z} from "zod";
export const refreshSecondsSchema=z.union([z.literal(0),z.literal(30),z.literal(60),z.literal(120),z.literal(180),z.literal(300),z.literal(600)]);
export type RefreshSeconds=z.infer<typeof refreshSecondsSchema>;
export const deviceRefreshSchema=z.object({mode:z.enum(["PERSONAL_FIRST","DEVICE_FIRST","FIXED"]),seconds:refreshSecondsSchema.nullable()}).strict().refine(p=>p.mode!=="FIXED"||p.seconds!==null);
export type DeviceRefresh=z.infer<typeof deviceRefreshSchema>;
export const defaultRefresh:DeviceRefresh={mode:"PERSONAL_FIRST",seconds:null};
export function resolveRefresh(device:DeviceRefresh,personal:RefreshSeconds|null){
 const d=deviceRefreshSchema.parse(device),p=refreshSecondsSchema.nullable().parse(personal);
 return {seconds:d.mode==="FIXED"?d.seconds!:d.mode==="DEVICE_FIRST"?d.seconds??p??0:p??d.seconds??0,
  fixed:d.mode==="FIXED",personal:p,device:d};
}
function key(kind:"DEVICE"|"USER",id:number){
 if(!Number.isSafeInteger(id)||id<1)throw Error("PIN_REFRESH_ID_INVALID");
 return "WORKSTATION_REFRESH_"+kind+":"+id;
}
async function read(request:sql.Request,k:string):Promise<unknown>{
 const rows=(await request.input("refreshKey",sql.NVarChar(100),k).query("SELECT SettingValue FROM uqp.SystemSetting WITH(HOLDLOCK) WHERE SettingKey=@refreshKey")).recordset;
 if(!rows.length)return null;
 if(rows.length!==1||typeof rows[0].SettingValue!=="string")throw Error("PIN_REFRESH_INVALID");
 return JSON.parse(rows[0].SettingValue);
}
export async function readDeviceRefresh(req:sql.Request,id:number){return deviceRefreshSchema.parse(await read(req,key("DEVICE",id))??defaultRefresh);}
export async function readPersonalRefresh(req:sql.Request,id:number){return refreshSecondsSchema.nullable().parse(await read(req,key("USER",id)));}
async function write(req:sql.Request,k:string,value:unknown,station:number|null){
 await req.input("refreshKey",sql.NVarChar(100),k).input("refreshValue",sql.NVarChar(1000),value===null?null:JSON.stringify(value)).input("station",sql.BigInt,station).query(`
 IF @refreshValue IS NULL DELETE FROM uqp.SystemSetting WHERE SettingKey=@refreshKey;
 ELSE BEGIN
 UPDATE uqp.SystemSetting SET SettingValue=@refreshValue,UpdatedAtUtc=SYSUTCDATETIME() WHERE SettingKey=@refreshKey;
 IF @@ROWCOUNT=0 INSERT INTO uqp.SystemSetting(SettingKey,SettingValue,Description) VALUES(@refreshKey,@refreshValue,N'工作站查詢刷新設定');
 END;
 IF @station IS NOT NULL UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME() WHERE WorkstationId=@station AND AuthMethod=N'PIN' AND RevokedAtUtc IS NULL;
 `);
}
export async function writeDeviceRefresh(req:sql.Request,id:number,value:DeviceRefresh){return write(req,key("DEVICE",id),deviceRefreshSchema.parse(value),id);}
export async function writePersonalRefresh(req:sql.Request,id:number,value:RefreshSeconds|null){return write(req,key("USER",id),refreshSecondsSchema.nullable().parse(value),null);}
