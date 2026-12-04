import test from "node:test";
import assert from "node:assert/strict";
import {assertFixedQueryDefault,resolveQueryDefault,type QueryDefaults} from "./workstationQueryDefaults.js";
const prefs:QueryDefaults={available:true,personalQueryId:4,device:{mode:"PERSONAL_FIRST",queryId:5,revision:1}};
test("defaults resolve only against live eligible queries and never fall back in fixed mode",()=>{
 assert.equal(resolveQueryDefault(prefs,[4,5]).defaultQueryId,4);
 assert.equal(resolveQueryDefault(prefs,[5]).defaultQueryId,5);
 assert.equal(resolveQueryDefault({...prefs,device:{...prefs.device,mode:"DEVICE_FIRST"}},[4,5]).defaultQueryId,5);
 assert.equal(resolveQueryDefault({...prefs,device:{...prefs.device,mode:"FIXED"}},[4]).defaultQueryId,null);
 assert.equal(resolveQueryDefault(prefs,[]).personalQueryId,null);
});
test("fixed device default rejects direct requests for every other root query including invalidated default",()=>{
 const device={...prefs.device,mode:"FIXED" as const};
 assert.doesNotThrow(()=>assertFixedQueryDefault(device,5));
 assert.throws(()=>assertFixedQueryDefault(device,4),/PIN_FIXED_QUERY_REQUIRED/);
 assert.throws(()=>assertFixedQueryDefault({...device,queryId:null},5),/PIN_FIXED_QUERY_REQUIRED/);
});

test("execution mode follows the selected personal or device preference, never an ineligible root",()=>{
 const p:QueryDefaults={...prefs,personalExecutionMode:"HIERARCHY",device:{...prefs.device,executionMode:"EXECUTE"}};
 assert.equal(resolveQueryDefault(p,[4,5]).defaultExecutionMode,"HIERARCHY");
 assert.equal(resolveQueryDefault(p,[5]).defaultExecutionMode,"EXECUTE");
 assert.equal(resolveQueryDefault({...p,device:{...p.device,mode:"DEVICE_FIRST"}},[4,5]).defaultExecutionMode,"EXECUTE");
 assert.equal(resolveQueryDefault({...p,device:{...p.device,mode:"DEVICE_FIRST"}},[4]).defaultExecutionMode,"HIERARCHY");
 assert.equal(resolveQueryDefault({...p,device:{...p.device,mode:"FIXED"}},[4]).defaultExecutionMode,"MANUAL");
 assert.equal(resolveQueryDefault(prefs,[4,5]).defaultExecutionMode,"MANUAL");
 assert.equal(resolveQueryDefault(p,[]).defaultExecutionMode,"MANUAL");
});

test("device font does not depend on the selected query or personal preference",()=>{
 const p:QueryDefaults={...prefs,device:{...prefs.device,queryId:null,fontSize:"extra-large"}};
 assert.equal(resolveQueryDefault(p,[4]).deviceFontSize,"extra-large");
 assert.equal(resolveQueryDefault(p,[]).deviceFontSize,"extra-large");
 assert.equal(resolveQueryDefault(prefs,[4]).deviceFontSize,"medium");
});

import {devicePagePolicySchema,effectivePageSize} from "./workstationPagePolicy.js";
test("device pagination is independent of default query and bounds fixed/default values",()=>{
 const p:QueryDefaults={...prefs,device:{...prefs.device,queryId:null,pagePolicy:{mode:"FIXED",pageSize:15}}};
 assert.deepEqual(resolveQueryDefault(p,[]).devicePagePolicy,{mode:"FIXED",pageSize:15});
 assert.equal(effectivePageSize({mode:"FIXED",pageSize:15},20,100),15);
 assert.equal(effectivePageSize({mode:"DEFAULT",pageSize:15},20,50),50);
 for(const invalid of [{mode:"FIXED",pageSize:0},{mode:"DEFAULT",pageSize:101},{mode:"INHERIT",pageSize:20},{mode:"FIXED",pageSize:1.5}])assert.equal(devicePagePolicySchema.safeParse(invalid).success,false);
});

import {deviceRefreshSchema,resolveRefresh} from "./workstationRefreshPolicy.js";
test("refresh preference distinguishes manual zero from inherited null",()=>{
 assert.equal(resolveRefresh({mode:"PERSONAL_FIRST",seconds:60},0).seconds,0);
 assert.equal(resolveRefresh({mode:"PERSONAL_FIRST",seconds:60},null).seconds,60);
 assert.equal(resolveRefresh({mode:"DEVICE_FIRST",seconds:0},60).seconds,0);
 assert.equal(resolveRefresh({mode:"DEVICE_FIRST",seconds:null},60).seconds,60);
 assert.equal(resolveRefresh({mode:"FIXED",seconds:120},30).seconds,120);
 assert.equal(deviceRefreshSchema.safeParse({mode:"FIXED",seconds:null}).success,false);
 assert.equal(deviceRefreshSchema.safeParse({mode:"DEFAULT",seconds:1}).success,false);
});

import {deviceFullscreenSchema,resolveFullscreen} from "./workstationFullscreenPolicy.js";
test("fullscreen policy preserves explicit false and fixed device preference",()=>{
 assert.equal(resolveFullscreen({mode:"PERSONAL_FIRST",enabled:true},false).enabled,false);
 assert.equal(resolveFullscreen({mode:"DEVICE_FIRST",enabled:null},true).enabled,true);
 assert.equal(resolveFullscreen({mode:"FIXED",enabled:false},true).enabled,false);
 assert.equal(deviceFullscreenSchema.safeParse({mode:"FIXED",enabled:null}).success,false);
});
