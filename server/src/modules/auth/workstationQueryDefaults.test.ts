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
