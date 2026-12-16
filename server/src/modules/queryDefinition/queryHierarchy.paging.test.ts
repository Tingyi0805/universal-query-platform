import test from 'node:test';
import assert from 'node:assert/strict';
import {hierarchyFixture} from './queryHierarchy.testFixture.js';
test('source drift blocks stale actions and permits explicit refresh with new row handles',async()=>{
 const f=hierarchyFixture(),first=await f.service.create(1,'actor',{},f.identity,f.meta) as any;
 const original=f.deps.page;f.deps.page=async(...args)=>({...await original(...args),sourceWitness:'4:'+'e'.repeat(64)});
 const successes=f.state.successes;
 await assert.rejects(f.service.act(1,first.contextId,'actor',f.identity,{kind:'PAGE',controls:{page:2,search:null,sort:null}},f.meta),/SOURCE_PAGE_CHANGED/);
 await assert.rejects(f.service.act(1,first.contextId,'actor',f.identity,{kind:'BACK'},f.meta),/SOURCE_PAGE_CHANGED/);
 await assert.rejects(f.service.act(1,first.contextId,'actor',f.identity,{kind:'NAVIGATE',edge:'open',rowRef:first.rowRefs[0]},f.meta),/SOURCE_PAGE_CHANGED/);
 assert.equal(f.state.successes,successes);
 const fresh=await f.service.act(1,first.contextId,'actor',f.identity,{kind:'REFRESH'},f.meta) as any;
 assert.equal(fresh.depth,1);assert.equal(fresh.pagination.page,1);
 assert.notEqual(fresh.rowRefs[0],first.rowRefs[0]);
 assert.equal(f.state.successes,successes+1);
 await assert.rejects(f.service.act(1,first.contextId,'actor',f.identity,{kind:'NAVIGATE',edge:'open',rowRef:first.rowRefs[0]},f.meta),/ROW_REFERENCE_INVALID/);
 assert.equal(f.state.successes,successes+1);
});
test('unsupported/absent source witness cannot produce a hierarchical delivery',async()=>{
 const f=hierarchyFixture(),original=f.deps.page;f.deps.page=async(...args)=>({...await original(...args),sourceWitness:undefined as any});
 await assert.rejects(f.service.create(1,'actor',{},f.identity,f.meta),/PAGING_WITNESS_REQUIRED/);
 assert.equal(f.state.successes,0);
});
