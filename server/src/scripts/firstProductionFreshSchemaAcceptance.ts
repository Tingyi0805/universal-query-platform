/** Fresh-schema witness only. Never connects to a configured UQP database.
 * Existing production installers remain unchanged; this does not authorize installation.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import sql from "mssql";
import { render923Draft, render923CatalogSql } from "../modules/dataset/datasetMetadata923Catalog.js";
import { render924InstallBatch, render924CatalogSql } from "../modules/dataset/datasetMetadata924Catalog.js";
import { installDisplay925 } from "./installDataset925.js";

const machine="uqp-first-schema-ci", db="UQP_FirstSchema_CI", port=14338;
const files=[
  "001_platform_identity.sql",
  "002_datasource.sql",
  "003_dataset_query_designer.sql",
  "004_parameter_designer.sql",
  "005_query_definition_and_access.sql",
  "006_audit_log.sql",
  "007_report_designer.sql",
  "008_system_settings.sql",
  "009_mysql_postgresql_datasource.sql",
  "010_odbc_datasource.sql",
  "011_query_category.sql",
  "012_query_archive.sql",
  "013_dataset_archive.sql",
  "014_version_history.sql",
  "015_version_retention.sql",
  "016_audit_retention.sql",
  "017_user_query_favorite.sql",
  "018_recent_query_usage_index.sql",
  "019_user_token_version.sql",
  "020_dashboard_base.sql",
  "021_dashboard_display_layout.sql",
  "022_dashboard_layout_designer.sql",
  "023_dynamic_date_parameters.sql",
  "024_dashboard_visual_styling.sql",
  "025_dashboard_display_device.sql",
  "026_dashboard_device_ip_restriction.sql",
  "900_dashboard_device_archive.sql",
  "901_dashboard_device_playback_settings.sql",
  "902_shared_workstation_foundation.sql",
  "903_quick_pin_policy.sql",
  "904_workstation_device_credentials.sql",
  "905_workstation_platform.sql",
  "906_patient_list_disclosure_audit.sql",
  "907_dataset_patient_audit_config.sql",
  "908_patient_audit_hmac_key_version.sql",
  "909_dashboard_device_disclosure.sql",
  "910_dataset_sensitive_columns.sql",
  "911_verify_dataset_sensitivity.sql",
  "912_custom_device_mask.sql",
  "913_dashboard_multi_dataset_sources.sql",
  "914_dashboard_source_paging.sql",
  "915_dashboard_security_reconciliation.sql",
  "916_workstation_management.sql",
  "917_dashboard_query_source_model.sql",
  "918_dashboard_query_playback_mode.sql",
  "919_dashboard_dataset_security_contract.sql",
  "920_dataset_definition_rowversion.sql",
  "921_datasource_native_parameter_versions.sql",
  "926_dashboard_device_lifecycle.sql",
  "927_workstation_pin_runtime.sql"
] as const;
const operatorFiles=[
 "929_Existing_UQP_TestDB.sql.txt",
 "930_Existing_UQP_TestDB_PortalVisibility.sql.txt",
 "931_Existing_UQP_TestDB_PinQueryDefaults.sql.txt",
 "932_Existing_UQP_TestDB_PinQueryExecution.sql.txt",
 "933_Existing_UQP_TestDB_PinQueryFont.sql.txt",
] as const;
const folder=new URL("../../../database/migrations/",import.meta.url);
const operatorFolder=new URL("../../../tools/operator/",import.meta.url);
let stage="PRECHECK";
async function ledger(pool:sql.ConnectionPool,name:string){
 await pool.request().input("f",sql.NVarChar(255),name).query("INSERT uqp.SchemaMigration(FileName) VALUES(@f)");
}
async function transactional(pool:sql.ConnectionPool,name:string,body:string,verify?: (request:sql.Request)=>Promise<void>){
 const tx=new sql.Transaction(pool);let aborted=false;tx.on("rollback",()=>{aborted=true;});await tx.begin();
 try{
  for(const batch of body.split(/^\s*GO\s*$/gim).map(s=>s.trim()).filter(Boolean))await new sql.Request(tx).batch(batch);
  if(verify)await verify(new sql.Request(tx));
  await new sql.Request(tx).input("f",sql.NVarChar(255),name).query("INSERT uqp.SchemaMigration(FileName) VALUES(@f)");
  await tx.commit();
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw e;}
}
async function checkCatalog(request:sql.Request,query:string,status:string){
 const major=Number(process.env.UQP_FIRST_SCHEMA_MAJOR);
 if(major===16){
  // Diagnostic only: prove the accepted 2019-only catalog rejects 2022.
  // Do not modify runtime catalog generation or existing install contracts.
  const original=await request.query(query);
  assert.equal(original.recordset[0]?.CatalogStatus,"REJECTED_UNKNOWN","ORIGINAL_2022_GATE_CHANGED");
  const guard="AND CONVERT(varchar(8),SERVERPROPERTY(N'ProductMajorVersion'))='15'";
  assert.equal(query.split(guard).length,2,"EXACT_CATALOG_ENGINE_GUARD_CHANGED");
  const diagnostic=query.replace(guard,"AND CONVERT(varchar(8),SERVERPROPERTY(N'ProductMajorVersion'))='16'");
  const actual=await request.query(diagnostic);
  if(actual.recordset[0]?.CatalogStatus!==status){
   const tail=diagnostic.indexOf("SELECT CASE WHEN v.ok<>1 THEN");
   assert.ok(tail>0,"CATALOG_DIAGNOSTIC_CTE_CHANGED");
   const details=await request.query(diagnostic.slice(0,tail)+" SELECT N'MISSING' Side,* FROM Missing UNION ALL SELECT N'UNEXPECTED' Side,* FROM Unexpected;");
   console.error("UQP_SQL2022_CATALOG_DIFF",JSON.stringify(details.recordset));
  }
  assert.equal(actual.recordset[0]?.CatalogStatus,status,"SQL2022_EXACT_CATALOG_DIAGNOSTIC");
  console.log("UQP_SQL2022_ORIGINAL_GATE_REJECTED_DIAGNOSTIC_"+status);
  return;
 }
 assert.equal((await request.query(query)).recordset[0]?.CatalogStatus,status);
}
function replaceOnce(s:string,old:string,next:string){
 assert.equal(s.split(old).length,2,"SOURCE_GUARD_CHANGED");return s.replace(old,next);
}
/** Only the CI harness adapts the exact reviewed target assertions. The checked-in
 * test-only files are untouched; no SQL text generated here is a release installer. */
function isolatedOperatorSql(raw:string,index:number){
 let body=raw.replace(/\r\n/g,"\n");
 if(index===0)body=replaceOnce(body,"USE [UniversalQueryPlatform];\nGO\n","");
 body=replaceOnce(body,"@@SERVERNAME <> N'EINOV-VPN'","@@SERVERNAME <> N'"+machine+"'");
 body=replaceOnce(body,"DB_NAME() <> N'UniversalQueryPlatform'","DB_NAME() <> N'"+db+"'");
 assert.ok(!/^\s*USE\s+\[/im.test(body),"UNEXPECTED_USE");
 return body;
}
async function main(){
 assert.equal(process.env.GITHUB_ACTIONS,"true");
 assert.equal(process.env.UQP_FIRST_SCHEMA_DISPOSABLE,"YES");
 const password=process.env.UQP_FIRST_SCHEMA_PASSWORD;
 const major=Number(process.env.UQP_FIRST_SCHEMA_MAJOR);
 assert.ok(password&&[15,16].includes(major),"CI_REQUIRED");
 assert.deepEqual((await readdir(folder)).filter(n=>/^\d+_.*\.sql$/i.test(n)).sort(),[...files]);
 const config:sql.config={server:"127.0.0.1",port,user:"sa",password,database:"master",
 options:{encrypt:true,trustServerCertificate:true},connectionTimeout:3000,requestTimeout:60000,pool:{min:0,max:2}};
 let master:sql.ConnectionPool|undefined;
 for(let i=0;i<45;i++){
  const attempt=new sql.ConnectionPool(config);
  try{master=await attempt.connect();break;}catch{await attempt.close().catch(()=>undefined);await new Promise(r=>setTimeout(r,1000));}
 }
 assert.ok(master,"CI_STARTUP_FAILED");
 let pool:sql.ConnectionPool|undefined;
 try{
  const id=(await master.request().query("SELECT @@SERVERNAME S,DB_NAME() D,ORIGINAL_LOGIN() L,CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) M,CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) V,DB_ID(N'"+db+"') Existing")).recordset[0];
  assert.deepEqual({S:id.S,D:id.D,L:id.L,M:id.M,V:id.V,Existing:id.Existing},{S:machine,D:"master",L:"sa",M:machine,V:major,Existing:null},"CI_TARGET_MISMATCH");
  await master.request().batch("CREATE DATABASE ["+db+"]; ALTER DATABASE ["+db+"] SET COMPATIBILITY_LEVEL=150;");
  pool=await new sql.ConnectionPool({...config,database:db}).connect();
  const target=(await pool.request().query("SELECT @@SERVERNAME S,DB_NAME() D,ORIGINAL_LOGIN() L")).recordset[0];
  assert.deepEqual(target,{S:machine,D:db,L:"sa"});
  await pool.request().batch("CREATE SCHEMA uqp");
  await pool.request().batch("CREATE TABLE uqp.SchemaMigration(FileName NVARCHAR(255) NOT NULL PRIMARY KEY,AppliedAtUtc DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME())");
  for(const file of files.slice(0,48)){
   stage=file;await transactional(pool,file,await readFile(new URL(file,folder),"utf8"));
  }
  stage="923";await checkCatalog(pool.request(),render923CatalogSql(),"NOT_INSTALLED");
  await transactional(pool,"923_dataset_metadata.sql","SET ANSI_NULLS ON; SET QUOTED_IDENTIFIER ON; SET XACT_ABORT ON;\n"+render923Draft(),r=>checkCatalog(r,render923CatalogSql(),"EXACT_MATCH"));
  stage="924";await checkCatalog(pool.request(),render924CatalogSql(),"NOT_INSTALLED");
  await transactional(pool,"924_dataset_security_scope_binding.sql",await render924InstallBatch(),r=>checkCatalog(r,render924CatalogSql(),"EXACT_MATCH"));
  stage="925";assert.equal(await installDisplay925(pool,false),"ABSENT");assert.equal(await installDisplay925(pool,true),"EXACT_MATCH");
  // 925's reviewed installer owns its transaction and has no historical ledger receipt.
  assert.equal(await installDisplay925(pool,false),"EXACT_MATCH");
  for(const file of files.slice(48)){
   stage=file;await transactional(pool,file,await readFile(new URL(file,folder),"utf8"));
  }
  for(const [index,file] of operatorFiles.entries()){
   stage=file;
   const body=isolatedOperatorSql(await readFile(new URL(file,operatorFolder),"utf8"),index);
   // Original SQL owns transaction. CI records a witness only after success.
   const result:sql.IResult<{Result:string}>=await pool.request().batch<{Result:string}>(body);
   const expected=["PR99_PR100_EXISTING_TEST_DB_929_INSTALL_PASS","QUERY_PORTAL_930_PASS","PIN_QUERY_DEFAULTS_931_PASS","PIN_QUERY_EXECUTION_932_PASS","PIN_QUERY_FONT_933_PASS"][index];
   assert.equal(result.recordset?.[0]?.Result,expected);
   await ledger(pool,"CI_WITNESS_"+file);
  }
  stage="FINAL";
  await checkCatalog(pool.request(),render923CatalogSql(),"EXACT_MATCH");
  await checkCatalog(pool.request(),render924CatalogSql(),"EXACT_MATCH");
  assert.equal(await installDisplay925(pool,false),"EXACT_MATCH");
  const counts=(await pool.request().query("SELECT (SELECT COUNT(*) FROM uqp.AppUser) Users,(SELECT COUNT(*) FROM uqp.UserRole) UserRoles,(SELECT COUNT(*) FROM uqp.Dataset) Datasets,(SELECT COUNT(*) FROM uqp.QueryDefinition) Queries,(SELECT COUNT(*) FROM uqp.SchemaMigration) Ledger")).recordset[0];
  assert.deepEqual(counts,{Users:0,UserRoles:0,Datasets:0,Queries:0,Ledger:57});
  if(major===16)console.log("UQP_SQL2022_DIAGNOSTIC_ONLY_PASS;ORIGINAL_ENGINE_GATE_UNCHANGED;NOT_INSTALL_AUTHORIZATION;LEDGER_WITNESSES="+counts.Ledger);
  else console.log("UQP_FIRST_SCHEMA_CI_PASS:SQL_MAJOR="+major+";LEDGER_WITNESSES="+counts.Ledger+";NO_OLD_DATA");
 }finally{if(pool)await pool.close();await master.close();}
}
main().catch(e=>{console.error("UQP_FIRST_SCHEMA_CI_FAILED:"+stage,e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
