import sql from "mssql";
import {z} from "zod";
export const fullscreenValueSchema=z.boolean();
export type FullscreenValue=z.infer<typeof fullscreenValueSchema>;
export const deviceFullscreenSchema=z.object({mode:z.enum(["PERSONAL_FIRST","DEVICE_FIRST","FIXED"]),enabled:fullscreenValueSchema.nullable()}).strict().refine(p=>p.mode!=="FIXED"||p.enabled!==null);
export type DeviceFullscreen=z.infer<typeof deviceFullscreenSchema>;
export const defaultFullscreen:DeviceFullscreen={mode:"PERSONAL_FIRST",enabled:null};
export function resolveFullscreen(device:DeviceFullscreen,personal:FullscreenValue|null){
 const d=deviceFullscreenSchema.parse(device),p=fullscreenValueSchema.nullable().parse(personal);
 return {enabled:d.mode==="FIXED"?d.enabled!:d.mode==="DEVICE_FIRST"?d.enabled??p??false:p??d.enabled??false,
  fixed:d.mode==="FIXED",personal:p,device:d};
}
function key(kind:"DEVICE"|"USER",id:number){
 if(!Number.isSafeInteger(id)||id<1)throw Error("PIN_FULLSCREEN_ID_INVALID");
 return "WORKSTATION_FULLSCREEN_"+kind+":"+id;
}
async function read(request:sql.Request,k:string):Promise<unknown>{
 const rows=(await request.input("fullscreenKey",sql.NVarChar(100),k).query("SELECT SettingValue FROM uqp.SystemSetting WITH(HOLDLOCK) WHERE SettingKey=@fullscreenKey")).recordset;
 if(!rows.length)return null;
 if(rows.length!==1||typeof rows[0].SettingValue!=="string")throw Error("PIN_FULLSCREEN_INVALID");
 return JSON.parse(rows[0].SettingValue);
}
export async function readDeviceFullscreen(req:sql.Request,id:number){return deviceFullscreenSchema.parse(await read(req,key("DEVICE",id))??defaultFullscreen);}
export async function readPersonalFullscreen(req:sql.Request,id:number){return fullscreenValueSchema.nullable().parse(await read(req,key("USER",id)));}
async function write(req:sql.Request,k:string,value:unknown,station:number|null){
 await req.input("fullscreenKey",sql.NVarChar(100),k).input("fullscreenValue",sql.NVarChar(1000),value===null?null:JSON.stringify(value)).input("station",sql.BigInt,station).query(`
 IF @fullscreenValue IS NULL DELETE FROM uqp.SystemSetting WHERE SettingKey=@fullscreenKey;
 ELSE BEGIN
 UPDATE uqp.SystemSetting SET SettingValue=@fullscreenValue,UpdatedAtUtc=SYSUTCDATETIME() WHERE SettingKey=@fullscreenKey;
 IF @@ROWCOUNT=0 INSERT INTO uqp.SystemSetting(SettingKey,SettingValue,Description) VALUES(@fullscreenKey,@fullscreenValue,N'工作站全螢幕設定');
 END;
 IF @station IS NOT NULL UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME() WHERE WorkstationId=@station AND AuthMethod=N'PIN' AND RevokedAtUtc IS NULL;
 `);
}
export async function writeDeviceFullscreen(req:sql.Request,id:number,value:DeviceFullscreen){return write(req,key("DEVICE",id),deviceFullscreenSchema.parse(value),id);}
export async function writePersonalFullscreen(req:sql.Request,id:number,value:FullscreenValue|null){return write(req,key("USER",id),fullscreenValueSchema.nullable().parse(value),null);}
