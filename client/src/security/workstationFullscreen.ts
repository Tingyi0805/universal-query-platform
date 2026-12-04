export type DeviceFullscreen={mode:"PERSONAL_FIRST"|"DEVICE_FIRST"|"FIXED";enabled:boolean|null};
export type FullscreenPreference={enabled:boolean;fixed:boolean;personal:boolean|null;device:DeviceFullscreen};
export const windowed:FullscreenPreference={enabled:false,fixed:false,personal:null,device:{mode:"PERSONAL_FIRST",enabled:null}};
