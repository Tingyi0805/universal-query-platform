import sql from "mssql";
import {z} from "zod";
export const pageSizeSchema=z.number().int().min(1).max(100);
export const devicePagePolicySchema=z.discriminatedUnion("mode",[
 z.object({mode:z.literal("INHERIT"),pageSize:z.null()}).strict(),
 z.object({mode:z.literal("DEFAULT"),pageSize:pageSizeSchema}).strict(),
 z.object({mode:z.literal("FIXED"),pageSize:pageSizeSchema}).strict()
]);
export type DevicePagePolicy=z.infer<typeof devicePagePolicySchema>;
export const inheritPagePolicy:DevicePagePolicy={mode:"INHERIT",pageSize:null};
export function effectivePageSize(policy:DevicePagePolicy,base:number,requested?:number){
 const p=devicePagePolicySchema.parse(policy);
 return p.mode==="FIXED"?p.pageSize:pageSizeSchema.parse(requested??p.pageSize??base);
}
function key(station:number){
 if(!Number.isSafeInteger(station)||station<1)throw Error("PIN_DEVICE_PAGE_POLICY_INVALID");
 return "WORKSTATION_PIN_PAGE_POLICY:"+station;
}
export async function readDevicePagePolicy(request:sql.Request,station:number):Promise<DevicePagePolicy>{
 const rows=(await request.input("pagePolicyKey",sql.NVarChar(100),key(station))
  .query("SELECT SettingValue FROM uqp.SystemSetting WITH(HOLDLOCK) WHERE SettingKey=@pagePolicyKey")).recordset;
 if(!rows.length)return {...inheritPagePolicy};
 if(rows.length!==1||typeof rows[0].SettingValue!=="string")throw Error("PIN_DEVICE_PAGE_POLICY_INVALID");
 try{return devicePagePolicySchema.parse(JSON.parse(rows[0].SettingValue));}catch{throw Error("PIN_DEVICE_PAGE_POLICY_INVALID");}
}
export async function writeDevicePagePolicy(request:sql.Request,station:number,policy:DevicePagePolicy){
 const p=devicePagePolicySchema.parse(policy);
 await request.input("pagePolicyKey",sql.NVarChar(100),key(station))
  .input("pagePolicyValue",sql.NVarChar(1000),p.mode==="INHERIT"?null:JSON.stringify(p)).input("station",sql.BigInt,station).query(`
   IF @pagePolicyValue IS NULL DELETE FROM uqp.SystemSetting WHERE SettingKey=@pagePolicyKey;
   ELSE BEGIN
    UPDATE uqp.SystemSetting SET SettingValue=@pagePolicyValue,UpdatedAtUtc=SYSUTCDATETIME() WHERE SettingKey=@pagePolicyKey;
    IF @@ROWCOUNT=0 INSERT uqp.SystemSetting(SettingKey,SettingValue,Description)
      VALUES(@pagePolicyKey,@pagePolicyValue,N'工作站分頁顯示設定');
   END;
   UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME()
    WHERE WorkstationId=@station AND AuthMethod=N'PIN' AND RevokedAtUtc IS NULL;`);
}
