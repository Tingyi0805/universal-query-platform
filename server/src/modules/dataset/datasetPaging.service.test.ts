import test from "node:test";
import assert from "node:assert/strict";
import {compileSavedPage,createSavedDatasetPager,savedPageDependencies,type SavedPagePlan} from "./datasetPaging.service.js";
import type {ExecuteQueryInput} from "../datasource/adapters/datasourceAdapter.js";
import type {QueryResult} from "../../query/query.types.js";
const plan:SavedPagePlan={page:2,pageSize:10,orderBy:["ID"],search:{column:"姓名",text:"王%_[~' OR 1=1"},sort:{column:"姓名",direction:"DESC"}};
for(const type of ["SQLSERVER","ORACLE"] as const)test(`${type}: DB COUNT/OFFSET, Unicode, saved binds and literal wildcard search`,()=>{
 const c=compileSavedPage("SELECT ID, 姓名 FROM Visits WHERE CLINIC={{CLINIC}};",type,{CLINIC:"SYNTHETIC"},plan);
 assert.match(c.countSql,/COUNT(?:_BIG)?\(\*\)/);if(type==="SQLSERVER")assert.match(c.pageSql,/OFFSET .* ROWS FETCH NEXT .* ROWS ONLY/);else{assert.match(c.pageSql,/ROW_NUMBER\(\) OVER\(ORDER BY/);assert.match(c.pageSql,/UQP_HP_ROW_NUMBER>:/);assert(!c.pageSql.includes("FETCH NEXT"));}
 assert(!c.pageSql.includes(plan.search!.text));assert(!c.pageSql.includes("SYNTHETIC"));assert.equal(c.binds.CLINIC,"SYNTHETIC");
 assert.match(String(c.binds.UQP_HP_SEARCH),/~%~_/);assert.match(c.pageSql,/姓名/);
});
for(const source of ["WITH x AS(SELECT 1 a) SELECT a FROM x","SELECT 1 a ORDER BY a","SELECT 1;SELECT 2","SELECT * INTO t FROM q","DELETE FROM q","SELECT * FROM OPENQUERY(x,'SELECT 1')"])
 test("non-composable/read-write SQL is refused before any execution: "+source.slice(0,22),()=>assert.throws(()=>compileSavedPage(source,"SQLSERVER",{},plan)));
test("dialect, field injection, invalid sort and bind namespace collisions are refused",()=>{
 for(const p of [{...plan,orderBy:["ID];DROP TABLE t--"]},{...plan,sort:{column:"ID",direction:"DESC;DELETE"}},{...plan,page:0},{...plan,pageSize:101}])
  assert.throws(()=>compileSavedPage("SELECT ID FROM t","SQLSERVER",{},p as SavedPagePlan));
 assert.throws(()=>compileSavedPage("SELECT ID FROM t","MYSQL",{},plan));
 assert.throws(()=>compileSavedPage("SELECT 1 AS UQP_HP_ROW_NUMBER FROM t","ORACLE",{},plan));
 assert.throws(()=>compileSavedPage("SELECT {{UQP_HP_SEARCH}} ID FROM t","SQLSERVER",{UQP_HP_SEARCH:"x"},plan));
});
async function fixture(countValue:unknown=45,cap=100,type:"SQLSERVER"|"ORACLE"="SQLSERVER"){
 const calls:{sql:string;binds:Record<string,unknown>;maxRows:number}[]=[];let invalid=false,duplicate=false,changed=false,snapshots=0;
 const executeOracle=async(input:ExecuteQueryInput):Promise<QueryResult>=>{
  calls.push(input);
  const isCount=input.sql.includes(" AS UQP_HP_TOTAL"),start=Number(input.binds.UQP_HP_OFFSET??0),limit=Number(input.binds.UQP_HP_LIMIT??0);
  const rows=isCount?[{UQP_HP_TOTAL:countValue,UQP_HP_MAX_GROUP:Number(countValue)===0?0:duplicate?2:1}]:
   Array.from({length:Math.max(0,Math.min(limit,Number(countValue)-start))},(_,i)=>({ID:start+i+1,NAME:changed?"異動":"合成",UQP_HP_ROW_NUMBER:start+i+1}));
  return {columns:isCount?[{name:"UQP_HP_TOTAL"},{name:"UQP_HP_MAX_GROUP"}]:[{name:"ID"},{name:"NAME"},{name:"UQP_HP_ROW_NUMBER"}],rows,truncated:invalid&&!isCount,rowCount:rows.length,elapsedMs:1};
 };
 const pager=createSavedDatasetPager({...savedPageDependencies,
  getDataset:async()=>({id:1,dataSourceId:2,sqlText:"SELECT ID, NAME FROM Visits",isActive:true,isArchived:false,maxRows:cap,queryTimeoutSec:5}) as any,
  getDataSourceConfig:async()=>({type,isActive:true,queryTimeoutSec:5}) as any,listDatasetParameters:async()=>[],
  createAdapter:async()=>({withReadOnlySnapshot:async(_config,_timeout,run)=>{snapshots++;return run(executeOracle);},testConnection:async()=>({ok:true,message:"synthetic"}),executeQuery:async(_config,input)=>{calls.push(input);
   if(type==="SQLSERVER")return {columns:[{name:"ID"},{name:"NAME"},{name:"UQP_HP_TOTAL"},{name:"UQP_HP_WITNESS"},{name:"UQP_HP_HAS_ROW"}],rows:Array.from({length:countValue===0?1:Number(input.binds.UQP_HP_LIMIT)},(_,i)=>({ID:countValue===0?null:11+i,NAME:countValue===0?null:"合成",UQP_HP_TOTAL:typeof countValue==="number"&&!Number.isSafeInteger(countValue)?countValue:String(countValue),UQP_HP_WITNESS:"f".repeat(64),UQP_HP_HAS_ROW:countValue===0?null:1})),truncated:invalid,rowCount:1,elapsedMs:1};
   const isCount=input.sql.includes(" AS UQP_HP_TOTAL");
   return {columns:[{name:"ID"},{name:"NAME"},...(type==="ORACLE"?[{name:"UQP_HP_ROW_NUMBER"}]:[])],rows:isCount?[{UQP_HP_TOTAL:countValue}]:countValue===0?[]:invalid?Array.from({length:11},()=>({ID:1,NAME:"x"})):[{ID:11,NAME:"合成",...(type==="ORACLE"?{UQP_HP_ROW_NUMBER:11}:{})}],truncated:invalid&&!isCount,rowCount:1,elapsedMs:1};}}),
 });
 return {calls,pager,invalid:()=>{invalid=true;},duplicate:()=>{duplicate=true;},changed:()=>{changed=true;},snapshots:()=>snapshots};
}
test("only requested DB page is fetched; never materializes the complete dataset",async()=>{
 const f=await fixture();const result=await f.pager(1,{}, {...plan,search:null,sort:null});
 assert.deepEqual(result.pagination,{page:2,pageSize:10,totalRows:45,totalPages:5,capped:false});assert.equal(f.calls.length,1);
 assert.equal(f.calls[0]!.binds.UQP_HP_OFFSET,10);assert.equal(f.calls[0]!.binds.UQP_HP_LIMIT,10);assert.equal(f.calls[0]!.maxRows,10);
});
test("Oracle internal paging ordinal is stripped from both metadata and delivered values",async()=>{
 const f=await fixture("45",100,"ORACLE"),r=await f.pager(1,{}, {...plan,search:null,sort:null});
 assert.match(f.calls[1]!.sql,/ROW_NUMBER\(\)/);assert.equal(f.calls[1]!.binds.UQP_HP_OFFSET,0);
 assert.deepEqual(r.result.columns,[{name:"ID"},{name:"NAME"}]);assert.deepEqual(r.result.rows,Array.from({length:10},(_,i)=>({ID:11+i,NAME:"合成"})));assert.match(r.sourceWitness,/^45:[a-f0-9]{64}$/);assert.equal(f.snapshots(),1);assert.equal(f.calls.length,2);
 assert(!JSON.stringify(r).includes("UQP_HP_ROW_NUMBER"));
});
test("Dataset maxRows is preserved, large COUNT stays exact and empty results still have column metadata",async()=>{
 const f=await fixture("9007199254740993",15),r=await f.pager(1,{}, {...plan,search:null,sort:null});
 assert.equal(r.pagination.capped,true);assert.equal(r.pagination.totalRows,15);assert.equal(f.calls[0]!.maxRows,5);
 const empty=await fixture(0);const z=await empty.pager(1,{}, {...plan,page:1,search:null,sort:null});assert.equal(z.pagination.totalPages,1);assert.equal(z.result.columns.length,2);
});
test("unsafe COUNT Number, unknown parameters, out-of-range page and truncated DB page fail closed",async()=>{
 const bad=await fixture(9007199254740992);await assert.rejects(bad.pager(1,{},plan),/HIERARCHY_COUNT_INVALID/);
 const f=await fixture();await assert.rejects(f.pager(1,{SQL:"DROP"},plan),/HIERARCHY_PARAMETERS_INVALID/);assert.equal(f.calls.length,0);
 await assert.rejects(f.pager(1,{}, {...plan,page:100}),/HIERARCHY_PAGE_OUT_OF_RANGE/);assert.equal(f.calls.length,1);
 const truncated=await fixture();truncated.invalid();await assert.rejects(truncated.pager(1,{},plan),/HIERARCHY_PAGE_INVALID/);
});

test("Oracle witness remains stable across pages and rejects changed rows or nonunique keys",async()=>{
 const f=await fixture("45",100,"ORACLE"),p={...plan,search:null,sort:null};
 const a=await f.pager(1,{}, {...p,page:1}),b=await f.pager(1,{}, {...p,page:2,expectedWitness:a.sourceWitness});
 assert.equal(a.sourceWitness,b.sourceWitness);assert.equal(b.result.rows[0]?.ID,11);
 f.changed();await assert.rejects(f.pager(1,{}, {...p,expectedWitness:a.sourceWitness}),/HIERARCHY_SOURCE_PAGE_CHANGED/);
 f.duplicate();await assert.rejects(f.pager(1,{},p),/HIERARCHY_NON_UNIQUE_ORDER/);
});
test("Oracle witnesses cap boundary and preserves metadata with no rows",async()=>{
 const p={...plan,page:1,search:null,sort:null};
 const f=await fixture(45,15,"ORACLE"),r=await f.pager(1,{},p);
 assert.equal(r.pagination.totalRows,15);assert.equal(r.pagination.capped,true);assert.equal(f.calls[1]?.maxRows,16);
 const empty=await fixture(0,100,"ORACLE"),z=await empty.pager(1,{},p);
 assert.equal(z.result.rowCount,0);assert.equal(z.result.columns.length,2);assert.match(z.sourceWitness,/^0:[a-f0-9]{64}$/);
});

for(const type of ["SQLSERVER","ORACLE"] as const)test(`${type}: configured compound order and temporary sort preserve tie-break directions`,()=>{
 const p:SavedPagePlan={...plan,orderBy:["SDATE","ID"],orderDirections:["DESC","ASC"],search:null,sort:null};
 const quote=(n:string)=>type==="SQLSERVER"?`[${n}]`:`"${n}"`;
 const c=compileSavedPage("SELECT SDATE, ID FROM t",type,{},p);
 assert.ok(c.pageSql.includes(`uqp_page.${quote("SDATE")} DESC,uqp_page.${quote("ID")} ASC`));
 if(c.consistentSql)assert.ok(c.consistentSql.includes(`uqp_rows.${quote("SDATE")} DESC,uqp_rows.${quote("ID")} ASC`));
 const sorted=compileSavedPage("SELECT SDATE, ID FROM t",type,{},{...p,sort:{column:"ID",direction:"DESC"}});
 assert.ok(sorted.pageSql.includes(`uqp_page.${quote("ID")} DESC,uqp_page.${quote("SDATE")} DESC`));
 for(const orderDirections of [["DESC"],["DESC","ASC","ASC"],["DESC;DELETE","ASC"]])assert.throws(()=>compileSavedPage("SELECT SDATE, ID FROM t",type,{},{...p,orderDirections} as SavedPagePlan));
 const legacy=compileSavedPage("SELECT SDATE, ID FROM t",type,{},{...p,orderDirections:undefined});assert.ok(legacy.pageSql.includes(`uqp_page.${quote("SDATE")} ASC,uqp_page.${quote("ID")} ASC`));
});

test("Oracle paging hoists standard CTEs and preserves analytic and nested ORDER BY",()=>{
 const source="WITH X AS (SELECT ID, SDATE, ROW_NUMBER() OVER (PARTITION BY ID ORDER BY SDATE DESC) RN FROM T WHERE ID={{KEY}}), Y AS (SELECT ID, SDATE FROM X WHERE RN=1) SELECT ID, SDATE FROM Y ORDER BY SDATE DESC;";
 const c=compileSavedPage(source,"ORACLE",{KEY:1},{...plan,orderBy:["ID"],search:null,sort:null});
 for(const statement of [c.oracleCountSql!,c.countSql,c.pageSql]){
  assert.match(statement,/^WITH X AS/);assert.match(statement,/PARTITION BY ID ORDER BY SDATE DESC/);
  assert.match(statement,/FROM \(SELECT ID, SDATE FROM Y ORDER BY SDATE DESC\) uqp_page/);assert.ok(!statement.includes("{{KEY}}"));
 }
 assert.equal(c.binds.KEY,1);
 const nested=compileSavedPage("SELECT ID FROM (SELECT ID FROM T ORDER BY ID DESC) WHERE ROWNUM<=10","ORACLE",{},{...plan,search:null,sort:null});
 assert.match(nested.pageSql,/ORDER BY ID DESC/);
});
test("SQL Server permits nested analytic ordering but rejects outer ORDER BY and CTEs; unsafe Oracle shapes remain rejected",()=>{
 const p={...plan,search:null,sort:null};
 const c=compileSavedPage("SELECT ID, ROW_NUMBER() OVER (ORDER BY ID DESC) RN FROM T","SQLSERVER",{},p);
 assert.match(c.consistentSql!,/ROW_NUMBER\(\) OVER \(ORDER BY ID DESC\)/);
 for(const source of ["SELECT ID FROM T ORDER BY ID","WITH X AS (SELECT ID FROM T) SELECT ID FROM X"])assert.throws(()=>compileSavedPage(source,"SQLSERVER",{},p));
 for(const source of ["WITH FUNCTION F RETURN NUMBER IS BEGIN RETURN 1; END; SELECT F FROM DUAL","WITH X AS (SELECT ID FROM T) DELETE FROM T","WITH X AS (SELECT ID FROM T) SEARCH DEPTH FIRST BY ID SET O SELECT ID FROM X","SELECT ID FROM T /* comment */","SELECT q'[x]' AS TXT, ID FROM T","SELECT ID FROM T ORDER BY ID FETCH FIRST 1 ROW ONLY","SELECT ID FROM (SELECT ID FROM T"]){
  assert.throws(()=>compileSavedPage(source,"ORACLE",{},p));
 }
});

test("Oracle retains only requested rows from bounded witness chunks, including a page crossing a chunk boundary",async()=>{
 const f=await fixture(450,450,"ORACLE"),p={...plan,search:null,sort:null,pageSize:75,page:3};
 const r=await f.pager(1,{},p);
 assert.equal(r.result.rowCount,75);assert.equal(r.result.rows[0]?.ID,151);assert.equal(r.result.rows.at(-1)?.ID,225);
 assert.deepEqual(f.calls.slice(1).map(c=>[c.binds.UQP_HP_OFFSET,c.binds.UQP_HP_LIMIT]),[[0,200],[200,200],[400,50]]);
 const last=await f.pager(1,{}, {...p,page:6,expectedWitness:r.sourceWitness});
 assert.equal(last.sourceWitness,r.sourceWitness);assert.equal(last.result.rows[0]?.ID,376);assert.equal(last.result.rows.at(-1)?.ID,450);
});
