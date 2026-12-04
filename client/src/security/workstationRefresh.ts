export const refreshOptions=[{value:0,label:"手動刷新"},{value:30,label:"每30秒"},{value:60,label:"每1分鐘"},{value:120,label:"每2分鐘"},{value:180,label:"每3分鐘"},{value:300,label:"每5分鐘"},{value:600,label:"每10分鐘"}] as const;
export type RefreshSeconds=typeof refreshOptions[number]["value"];
export type DeviceRefresh={mode:"PERSONAL_FIRST"|"DEVICE_FIRST"|"FIXED";seconds:RefreshSeconds|null};
export type RefreshPreference={seconds:RefreshSeconds;fixed:boolean;personal:RefreshSeconds|null;device:DeviceRefresh};
export const manualRefresh:RefreshPreference={seconds:0,fixed:false,personal:null,device:{mode:"PERSONAL_FIRST",seconds:null}};
