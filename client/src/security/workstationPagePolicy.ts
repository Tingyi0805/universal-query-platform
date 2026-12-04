export type DevicePagePolicy={mode:"INHERIT";pageSize:null}|{mode:"DEFAULT"|"FIXED";pageSize:number};
export const inheritPagePolicy:DevicePagePolicy={mode:"INHERIT",pageSize:null};
export const pageSizes=[5,10,15,20,25,30,50,100];
export function pageSizeOptions(current:number){return [...new Set([...pageSizes,current])].sort((a,b)=>a-b);}
export function pagePolicy(value:unknown):DevicePagePolicy{
 if(value===undefined)return inheritPagePolicy;
 const p=value as Partial<DevicePagePolicy>|null;
 if(p?.mode==="INHERIT"&&p.pageSize===null)return {mode:"INHERIT",pageSize:null};
 if((p?.mode==="DEFAULT"||p?.mode==="FIXED")&&typeof p.pageSize==="number"&&Number.isInteger(p.pageSize)&&p.pageSize>=1&&p.pageSize<=100)return {mode:p.mode,pageSize:p.pageSize};
 throw Error("PIN_DEVICE_PAGE_POLICY_INVALID");
}
