/** Initial provisioning for a NEW, separately created SQL2019 database.
 * No service startup, database creation/drop, .env update, or configured runtime DB access.
 * Existing/test databases are never accepted as initialization targets.
 */
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import sql from "mssql";
import {render923Draft,render923CatalogSql} from "../modules/dataset/datasetMetadata923Catalog.js";
import {render924InstallBatch,render924CatalogSql} from "../modules/dataset/datasetMetadata924Catalog.js";
import {displayCatalogSql,displayDdlUrl,validateDisplayCatalog} from "../modules/dataset/datasetDisplaySchema.js";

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

const later=["929_query_hierarchy.sql","930_query_portal_visibility.sql","931_pin_query_defaults.sql","932_pin_query_execution.sql","933_pin_query_font.sql"] as const;
const folder=new URL("../../../database/migrations/",import.meta.url);
const freshFolder=new URL("../../../database/first-production/",import.meta.url);
const metadata=["923_dataset_metadata.sql","924_dataset_security_scope_binding.sql","925_dataset_display_policy.sql"] as const;
export const expectedLedger=[...files.slice(0,48),...metadata,...files.slice(48),...later].sort();
type Target={server:string;database:string;login:string};
type Mode="preflight"|"initialize"|"transfer";
const fail=(code:string):never=>{throw new Error(code);};
const dbIdentifier=(v:string)=>/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(v)&&!["master","model","msdb","tempdb"].includes(v.toLowerCase());
const targetName=(v:string)=>dbIdentifier(v)&&/_Fresh_[A-Za-z0-9_]+$/.test(v);
const safeUsername=(v:string)=>v.length>0&&v.length<=100&&v.trim()===v;
function requireTarget(t:Target){if(!t.server||!t.login||!targetName(t.database))fail("NEW_DATABASE_TARGET_REQUIRED");}
async function attest(r:sql.Request,t:Target){
 const x=(await r.query("SELECT @@SERVERNAME S, DB_NAME() D, ORIGINAL_LOGIN() L, USER_ID() U, CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) V, (SELECT compatibility_level FROM sys.databases WHERE database_id=DB_ID()) C")).recordset[0];
 if(!x||x.S!==t.server||x.D!==t.database||x.L!==t.login||x.U!==1||x.V!==15||x.C!==150)fail("SQL2019_TARGET_ATTESTATION_FAILED");
}
async function lock(r:sql.Request){
 await r.batch("SET XACT_ABORT ON; SET LOCK_TIMEOUT 10000; DECLARE @r int; EXEC @r=sys.sp_getapplock @Resource=N'UQP_FIRST_PROVISIONING',@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=10000; IF @r IS NULL OR @r<0 THROW 51999,'FIRST_PROVISIONING_LOCK_FAILED',1;");
}
async function empty(r:sql.Request){
 const x=(await r.query("SELECT (SELECT COUNT(*) FROM sys.objects WHERE is_ms_shipped=0) Objects, (SELECT COUNT(*) FROM sys.schemas WHERE name=N'uqp') Uqp")).recordset[0];
 if(!x||x.Objects!==0||x.Uqp!==0)fail("TARGET_NOT_EMPTY_NEVER_REPAIR");
}
async function exact(r:sql.Request,q:string){
 if((await r.query(q)).recordset[0]?.CatalogStatus!=="EXACT_MATCH")fail("CATALOG_NOT_EXACT");
}
async function exact925(r:sql.Request,ddl:string){
 const status=validateDisplayCatalog((await r.query(displayCatalogSql)).recordsets as unknown as Record<string,any>[][],ddl);
 if(status!=="EXACT_MATCH")fail("925_CATALOG_NOT_EXACT");
}
async function record(tx:sql.Transaction,name:string){
 await new sql.Request(tx).input("f",sql.NVarChar(255),name).query("INSERT uqp.SchemaMigration(FileName) VALUES(@f)");
}
async function batches(tx:sql.Transaction,body:string){
 for(const b of body.split(/^\s*GO\s*$/gim).map(s=>s.trim()).filter(Boolean))await new sql.Request(tx).batch(b);
}
async function verifyLedger(r:sql.Request){
 const names=(await r.query("SELECT FileName FROM uqp.SchemaMigration")).recordset.map(x=>String(x.FileName)).sort();
 if(JSON.stringify(names)!==JSON.stringify(expectedLedger))fail("FIRST_PRODUCTION_LEDGER_MISMATCH");
}
export async function initializeFresh(pool:sql.ConnectionPool,t:Target){
 requireTarget(t);await attest(pool.request(),t);await empty(pool.request());
 const inventory=(await readdir(folder)).filter(n=>/^\d+_.*\.sql$/i.test(n)).sort();
 assert.deepEqual(inventory,[...files],"MIGRATION_INVENTORY_CHANGED");
 assert.deepEqual((await readdir(freshFolder)).filter(n=>/\.sql$/i.test(n)).sort(),[...later],"FRESH_SQL_INVENTORY_CHANGED");
 const ddl925=await readFile(displayDdlUrl,"utf8");
 const tx=new sql.Transaction(pool);let aborted=false;tx.on("rollback",()=>{aborted=true;});
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 let stage="PRECHECK";
 try{
  await lock(new sql.Request(tx));await attest(new sql.Request(tx),t);await empty(new sql.Request(tx));
  await new sql.Request(tx).batch("CREATE SCHEMA uqp");
  await new sql.Request(tx).batch("CREATE TABLE uqp.SchemaMigration(FileName NVARCHAR(255) NOT NULL PRIMARY KEY,AppliedAtUtc DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME())");
  for(const f of files.slice(0,48)){stage=f;await batches(tx,await readFile(new URL(f,folder),"utf8"));await record(tx,f);}
  stage="923";await batches(tx,"SET ANSI_NULLS ON; SET QUOTED_IDENTIFIER ON; SET XACT_ABORT ON;\n"+render923Draft());await exact(new sql.Request(tx),render923CatalogSql());await record(tx,metadata[0]);
  stage="924";await batches(tx,await render924InstallBatch());await exact(new sql.Request(tx),render924CatalogSql());await record(tx,metadata[1]);
  stage="925";await batches(tx,ddl925);await exact925(new sql.Request(tx),ddl925);await record(tx,metadata[2]);
  for(const f of files.slice(48)){stage=f;await batches(tx,await readFile(new URL(f,folder),"utf8"));await record(tx,f);}
  for(const f of later){stage=f;await batches(tx,await readFile(new URL(f,freshFolder),"utf8"));await record(tx,f);}
  stage="FINAL";await verifyLedger(new sql.Request(tx));await exact(new sql.Request(tx),render923CatalogSql());await exact(new sql.Request(tx),render924CatalogSql());await exact925(new sql.Request(tx),ddl925);
  const counts=(await new sql.Request(tx).query("SELECT (SELECT COUNT(*) FROM uqp.AppUser) Users,(SELECT COUNT(*) FROM uqp.UserRole) Roles,(SELECT COUNT(*) FROM uqp.Dataset) Datasets,(SELECT COUNT(*) FROM uqp.QueryDefinition) Queries")).recordset[0];
  if(!counts||Object.values(counts).some(v=>v!==0))fail("UNEXPECTED_BUSINESS_DATA");
  await tx.commit();
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("FRESH_INITIALIZE_FAILED:"+stage,{cause:e});}
 return expectedLedger.length;
}
/** Same SQL instance, original DB read-only from this transaction. Never emits credentials.
 * The operator explicitly selects one active LOCAL administrator. Other roles stay empty.
 */
export async function transferAccounts(pool:sql.ConnectionPool,t:Target,source:string,admin:string){
 requireTarget(t);
 if(!dbIdentifier(source)||source.toLowerCase()===t.database.toLowerCase()||!safeUsername(admin))fail("ACCOUNT_TRANSFER_TARGET_REQUIRED");
 await attest(pool.request(),t);
 const tx=new sql.Transaction(pool);let aborted=false;tx.on("rollback",()=>{aborted=true;});await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  await lock(new sql.Request(tx));await attest(new sql.Request(tx),t);await verifyLedger(new sql.Request(tx));
  const r=new sql.Request(tx);r.input("source",sql.NVarChar(128),source);r.input("admin",sql.NVarChar(100),admin);
  // Source identifier has a strict ASCII identifier allowlist. All data stays in SQL.
  const src="["+source+"].uqp.AppUser";
  const result:sql.IResult<{AccountCount:number;InactiveCount:number;AdminCount:number}>=await r.query(
   "IF DB_ID(@source) IS NULL OR DB_ID(@source)=DB_ID() THROW 51999,'SOURCE_DATABASE_MISMATCH',1;\n"+
   "IF EXISTS(SELECT 1 FROM uqp.AppUser) OR EXISTS(SELECT 1 FROM uqp.UserRole) OR EXISTS(SELECT 1 FROM uqp.Dataset) OR EXISTS(SELECT 1 FROM uqp.QueryDefinition) OR EXISTS(SELECT 1 FROM uqp.DataSource) OR EXISTS(SELECT 1 FROM uqp.Dashboard) THROW 51999,'TARGET_NOT_PRISTINE',1;\n"+
   "SELECT Username COLLATE DATABASE_DEFAULT Username,DisplayName COLLATE DATABASE_DEFAULT DisplayName,PasswordHash COLLATE DATABASE_DEFAULT PasswordHash,AuthProvider COLLATE DATABASE_DEFAULT AuthProvider,IsActive INTO #UqpIdentity FROM "+src+" WITH(HOLDLOCK);\n"+
   "IF EXISTS(SELECT 1 FROM #UqpIdentity WHERE AuthProvider<>N'LOCAL' OR (IsActive=1 AND (PasswordHash IS NULL OR DATALENGTH(PasswordHash)<>120 OR LEFT(PasswordHash,4) COLLATE Latin1_General_100_BIN2 NOT IN(N'$2a))) THROW 51999,'SOURCE_ACCOUNTS_REQUIRE_REVIEW',1;\n"+
   "IF EXISTS(SELECT Username FROM #UqpIdentity GROUP BY Username HAVING COUNT(*)>1) THROW 51999,'SOURCE_USERNAME_COLLISION',1;\n"+
   "IF (SELECT COUNT(*) FROM #UqpIdentity WHERE Username COLLATE Latin1_General_100_BIN2=@admin COLLATE Latin1_General_100_BIN2 AND IsActive=1 AND AuthProvider=N'LOCAL')<>1 THROW 51999,'ADMIN_NOT_ELIGIBLE',1;\n"+
   "IF (SELECT COUNT(*) FROM uqp.Role WHERE Code=N'SYSTEM_ADMIN' AND IsActive=1 AND IsSystem=1)<>1 THROW 51999,'SYSTEM_ROLE_NOT_READY',1;\n"+
   "INSERT uqp.AppUser(Username,DisplayName,PasswordHash,AuthProvider,IsActive) SELECT Username,DisplayName,PasswordHash,AuthProvider,IsActive FROM #UqpIdentity;\n"+
   "IF EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser) OR EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity) THROW 51999,'ACCOUNT_COPY_MISMATCH',1;\n"+
   "INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username COLLATE Latin1_General_100_BIN2=@admin COLLATE Latin1_General_100_BIN2 AND r.Code=N'SYSTEM_ADMIN';\n"+
   "IF (SELECT COUNT(*) FROM uqp.UserRole)<>1 THROW 51999,'ADMIN_MAPPING_MISMATCH',1;\n"+
   "SELECT COUNT(*) AccountCount,COALESCE(SUM(CASE WHEN IsActive=0 THEN 1 ELSE 0 END),0) InactiveCount,(SELECT COUNT(*) FROM uqp.UserRole) AdminCount FROM uqp.AppUser; DROP TABLE #UqpIdentity;");
  const counts=result.recordset?.[0];if(!counts||counts.AdminCount!==1||counts.AccountCount<1)fail("ACCOUNT_TRANSFER_VERIFICATION_FAILED");
  await tx.commit();return counts;
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("ACCOUNT_TRANSFER_FAILED_REVIEW_TARGET",{cause:e});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0] as Mode;
 if(!["preflight","initialize","transfer"].includes(mode)||args.length!==(mode==="preflight"?1:2)||mode!=="preflight"&&args[1]!=="--confirm")fail("EXPLICIT_MODE_REQUIRED");
 const e=process.env,t:Target={server:e.UQP_FIRST_EXPECTED_SERVER??"",database:e.UQP_FIRST_TARGET_DB??"",login:e.UQP_FIRST_INSTALL_LOGIN??""};
 requireTarget(t);
 if(!e.UQP_FIRST_CONNECT_HOST||!e.UQP_FIRST_INSTALL_PASSWORD)fail("EXPLICIT_CONNECTION_REQUIRED");
 if(mode!=="preflight"&&(e.UQP_FIRST_APPROVAL!=="I_APPROVE_NEW_DATABASE_ONLY"||e.UQP_FIRST_BACKUP_VERIFIED!=="YES"))fail("EXPLICIT_APPROVAL_BACKUP_REQUIRED");
 if(mode==="transfer"&&e.UQP_FIRST_AUTH_ROTATION_PLANNED!=="YES")fail("JWT_ROTATION_PLAN_REQUIRED");
 const port=Number(e.UQP_FIRST_CONNECT_PORT??"1433");if(!Number.isInteger(port)||port<1||port>65535)fail("INVALID_PORT");
 const pool=await new sql.ConnectionPool({server:e.UQP_FIRST_CONNECT_HOST,port,user:t.login,password:e.UQP_FIRST_INSTALL_PASSWORD,database:t.database,options:{encrypt:true,trustServerCertificate:e.UQP_FIRST_TRUST_CERTIFICATE==="YES"},requestTimeout:120000,pool:{min:0,max:2}}).connect();
 try{
  if(mode==="preflight"){await attest(pool.request(),t);await empty(pool.request());console.log("UQP_FIRST_EMPTY_TARGET_READY");}
  else if(mode==="initialize")console.log("UQP_FIRST_INITIALIZE_PASS:ledger="+await initializeFresh(pool,t));
  else console.log("UQP_FIRST_ACCOUNTS_PASS:"+JSON.stringify(await transferAccounts(pool,t,e.UQP_FIRST_SOURCE_DB??"",e.UQP_FIRST_ADMIN_USERNAME??"")));
 }finally{await pool.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e instanceof Error&&/^[A-Z0-9_:.-]+$/i.test(e.message)?e.message:"UQP_FIRST_PROVISIONING_FAILED");process.exitCode=1;});
,N'$2b))) THROW 51999,'SOURCE_ACCOUNTS_REQUIRE_REVIEW',1;\n"+
   "IF EXISTS(SELECT Username FROM #UqpIdentity GROUP BY Username HAVING COUNT(*)>1) THROW 51999,'SOURCE_USERNAME_COLLISION',1;\n"+
   "IF (SELECT COUNT(*) FROM #UqpIdentity WHERE Username=@admin AND IsActive=1 AND AuthProvider=N'LOCAL')<>1 THROW 51999,'ADMIN_NOT_ELIGIBLE',1;\n"+
   "IF (SELECT COUNT(*) FROM uqp.Role WHERE Code=N'SYSTEM_ADMIN' AND IsActive=1 AND IsSystem=1)<>1 THROW 51999,'SYSTEM_ROLE_NOT_READY',1;\n"+
   "INSERT uqp.AppUser(Username,DisplayName,PasswordHash,AuthProvider,IsActive) SELECT Username,DisplayName,PasswordHash,AuthProvider,IsActive FROM #UqpIdentity;\n"+
   "IF EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser) OR EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity) THROW 51999,'ACCOUNT_COPY_MISMATCH',1;\n"+
   "INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username=@admin AND r.Code=N'SYSTEM_ADMIN';\n"+
   "IF (SELECT COUNT(*) FROM uqp.UserRole)<>1 THROW 51999,'ADMIN_MAPPING_MISMATCH',1;\n"+
   "SELECT COUNT(*) AccountCount,COALESCE(SUM(CASE WHEN IsActive=0 THEN 1 ELSE 0 END),0) InactiveCount,(SELECT COUNT(*) FROM uqp.UserRole) AdminCount FROM uqp.AppUser; DROP TABLE #UqpIdentity;");
  const counts=result.recordset?.[0];if(!counts||counts.AdminCount!==1||counts.AccountCount<1)fail("ACCOUNT_TRANSFER_VERIFICATION_FAILED");
  await tx.commit();return counts;
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("ACCOUNT_TRANSFER_FAILED_REVIEW_TARGET",{cause:e});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0] as Mode;
 if(!["preflight","initialize","transfer"].includes(mode)||args.length!==(mode==="preflight"?1:2)||mode!=="preflight"&&args[1]!=="--confirm")fail("EXPLICIT_MODE_REQUIRED");
 const e=process.env,t:Target={server:e.UQP_FIRST_EXPECTED_SERVER??"",database:e.UQP_FIRST_TARGET_DB??"",login:e.UQP_FIRST_INSTALL_LOGIN??""};
 requireTarget(t);
 if(!e.UQP_FIRST_CONNECT_HOST||!e.UQP_FIRST_INSTALL_PASSWORD)fail("EXPLICIT_CONNECTION_REQUIRED");
 if(mode!=="preflight"&&(e.UQP_FIRST_APPROVAL!=="I_APPROVE_NEW_DATABASE_ONLY"||e.UQP_FIRST_BACKUP_VERIFIED!=="YES"))fail("EXPLICIT_APPROVAL_BACKUP_REQUIRED");
 if(mode==="transfer"&&e.UQP_FIRST_AUTH_ROTATION_PLANNED!=="YES")fail("JWT_ROTATION_PLAN_REQUIRED");
 const port=Number(e.UQP_FIRST_CONNECT_PORT??"1433");if(!Number.isInteger(port)||port<1||port>65535)fail("INVALID_PORT");
 const pool=await new sql.ConnectionPool({server:e.UQP_FIRST_CONNECT_HOST,port,user:t.login,password:e.UQP_FIRST_INSTALL_PASSWORD,database:t.database,options:{encrypt:true,trustServerCertificate:e.UQP_FIRST_TRUST_CERTIFICATE==="YES"},requestTimeout:120000,pool:{min:0,max:2}}).connect();
 try{
  if(mode==="preflight"){await attest(pool.request(),t);await empty(pool.request());console.log("UQP_FIRST_EMPTY_TARGET_READY");}
  else if(mode==="initialize")console.log("UQP_FIRST_INITIALIZE_PASS:ledger="+await initializeFresh(pool,t));
  else console.log("UQP_FIRST_ACCOUNTS_PASS:"+JSON.stringify(await transferAccounts(pool,t,e.UQP_FIRST_SOURCE_DB??"",e.UQP_FIRST_ADMIN_USERNAME??"")));
 }finally{await pool.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e instanceof Error&&/^[A-Z0-9_:.-]+$/i.test(e.message)?e.message:"UQP_FIRST_PROVISIONING_FAILED");process.exitCode=1;});
,N'$2y))) THROW 51999,'SOURCE_ACCOUNTS_REQUIRE_REVIEW',1;\n"+
   "IF EXISTS(SELECT Username FROM #UqpIdentity GROUP BY Username HAVING COUNT(*)>1) THROW 51999,'SOURCE_USERNAME_COLLISION',1;\n"+
   "IF (SELECT COUNT(*) FROM #UqpIdentity WHERE Username=@admin AND IsActive=1 AND AuthProvider=N'LOCAL')<>1 THROW 51999,'ADMIN_NOT_ELIGIBLE',1;\n"+
   "IF (SELECT COUNT(*) FROM uqp.Role WHERE Code=N'SYSTEM_ADMIN' AND IsActive=1 AND IsSystem=1)<>1 THROW 51999,'SYSTEM_ROLE_NOT_READY',1;\n"+
   "INSERT uqp.AppUser(Username,DisplayName,PasswordHash,AuthProvider,IsActive) SELECT Username,DisplayName,PasswordHash,AuthProvider,IsActive FROM #UqpIdentity;\n"+
   "IF EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser) OR EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity) THROW 51999,'ACCOUNT_COPY_MISMATCH',1;\n"+
   "INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username=@admin AND r.Code=N'SYSTEM_ADMIN';\n"+
   "IF (SELECT COUNT(*) FROM uqp.UserRole)<>1 THROW 51999,'ADMIN_MAPPING_MISMATCH',1;\n"+
   "SELECT COUNT(*) AccountCount,COALESCE(SUM(CASE WHEN IsActive=0 THEN 1 ELSE 0 END),0) InactiveCount,(SELECT COUNT(*) FROM uqp.UserRole) AdminCount FROM uqp.AppUser; DROP TABLE #UqpIdentity;");
  const counts=result.recordset?.[0];if(!counts||counts.AdminCount!==1||counts.AccountCount<1)fail("ACCOUNT_TRANSFER_VERIFICATION_FAILED");
  await tx.commit();return counts;
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("ACCOUNT_TRANSFER_FAILED_REVIEW_TARGET",{cause:e});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0] as Mode;
 if(!["preflight","initialize","transfer"].includes(mode)||args.length!==(mode==="preflight"?1:2)||mode!=="preflight"&&args[1]!=="--confirm")fail("EXPLICIT_MODE_REQUIRED");
 const e=process.env,t:Target={server:e.UQP_FIRST_EXPECTED_SERVER??"",database:e.UQP_FIRST_TARGET_DB??"",login:e.UQP_FIRST_INSTALL_LOGIN??""};
 requireTarget(t);
 if(!e.UQP_FIRST_CONNECT_HOST||!e.UQP_FIRST_INSTALL_PASSWORD)fail("EXPLICIT_CONNECTION_REQUIRED");
 if(mode!=="preflight"&&(e.UQP_FIRST_APPROVAL!=="I_APPROVE_NEW_DATABASE_ONLY"||e.UQP_FIRST_BACKUP_VERIFIED!=="YES"))fail("EXPLICIT_APPROVAL_BACKUP_REQUIRED");
 if(mode==="transfer"&&e.UQP_FIRST_AUTH_ROTATION_PLANNED!=="YES")fail("JWT_ROTATION_PLAN_REQUIRED");
 const port=Number(e.UQP_FIRST_CONNECT_PORT??"1433");if(!Number.isInteger(port)||port<1||port>65535)fail("INVALID_PORT");
 const pool=await new sql.ConnectionPool({server:e.UQP_FIRST_CONNECT_HOST,port,user:t.login,password:e.UQP_FIRST_INSTALL_PASSWORD,database:t.database,options:{encrypt:true,trustServerCertificate:e.UQP_FIRST_TRUST_CERTIFICATE==="YES"},requestTimeout:120000,pool:{min:0,max:2}}).connect();
 try{
  if(mode==="preflight"){await attest(pool.request(),t);await empty(pool.request());console.log("UQP_FIRST_EMPTY_TARGET_READY");}
  else if(mode==="initialize")console.log("UQP_FIRST_INITIALIZE_PASS:ledger="+await initializeFresh(pool,t));
  else console.log("UQP_FIRST_ACCOUNTS_PASS:"+JSON.stringify(await transferAccounts(pool,t,e.UQP_FIRST_SOURCE_DB??"",e.UQP_FIRST_ADMIN_USERNAME??"")));
 }finally{await pool.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e instanceof Error&&/^[A-Z0-9_:.-]+$/i.test(e.message)?e.message:"UQP_FIRST_PROVISIONING_FAILED");process.exitCode=1;});
) OR TRY_CONVERT(int,SUBSTRING(PasswordHash,5,2)) IS NULL OR TRY_CONVERT(int,SUBSTRING(PasswordHash,5,2)) NOT BETWEEN 4 AND 31 OR SUBSTRING(PasswordHash,7,1)<>N'))) THROW 51999,'SOURCE_ACCOUNTS_REQUIRE_REVIEW',1;\n"+
   "IF EXISTS(SELECT Username FROM #UqpIdentity GROUP BY Username HAVING COUNT(*)>1) THROW 51999,'SOURCE_USERNAME_COLLISION',1;\n"+
   "IF (SELECT COUNT(*) FROM #UqpIdentity WHERE Username=@admin AND IsActive=1 AND AuthProvider=N'LOCAL')<>1 THROW 51999,'ADMIN_NOT_ELIGIBLE',1;\n"+
   "IF (SELECT COUNT(*) FROM uqp.Role WHERE Code=N'SYSTEM_ADMIN' AND IsActive=1 AND IsSystem=1)<>1 THROW 51999,'SYSTEM_ROLE_NOT_READY',1;\n"+
   "INSERT uqp.AppUser(Username,DisplayName,PasswordHash,AuthProvider,IsActive) SELECT Username,DisplayName,PasswordHash,AuthProvider,IsActive FROM #UqpIdentity;\n"+
   "IF EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser) OR EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity) THROW 51999,'ACCOUNT_COPY_MISMATCH',1;\n"+
   "INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username=@admin AND r.Code=N'SYSTEM_ADMIN';\n"+
   "IF (SELECT COUNT(*) FROM uqp.UserRole)<>1 THROW 51999,'ADMIN_MAPPING_MISMATCH',1;\n"+
   "SELECT COUNT(*) AccountCount,COALESCE(SUM(CASE WHEN IsActive=0 THEN 1 ELSE 0 END),0) InactiveCount,(SELECT COUNT(*) FROM uqp.UserRole) AdminCount FROM uqp.AppUser; DROP TABLE #UqpIdentity;");
  const counts=result.recordset?.[0];if(!counts||counts.AdminCount!==1||counts.AccountCount<1)fail("ACCOUNT_TRANSFER_VERIFICATION_FAILED");
  await tx.commit();return counts;
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("ACCOUNT_TRANSFER_FAILED_REVIEW_TARGET",{cause:e});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0] as Mode;
 if(!["preflight","initialize","transfer"].includes(mode)||args.length!==(mode==="preflight"?1:2)||mode!=="preflight"&&args[1]!=="--confirm")fail("EXPLICIT_MODE_REQUIRED");
 const e=process.env,t:Target={server:e.UQP_FIRST_EXPECTED_SERVER??"",database:e.UQP_FIRST_TARGET_DB??"",login:e.UQP_FIRST_INSTALL_LOGIN??""};
 requireTarget(t);
 if(!e.UQP_FIRST_CONNECT_HOST||!e.UQP_FIRST_INSTALL_PASSWORD)fail("EXPLICIT_CONNECTION_REQUIRED");
 if(mode!=="preflight"&&(e.UQP_FIRST_APPROVAL!=="I_APPROVE_NEW_DATABASE_ONLY"||e.UQP_FIRST_BACKUP_VERIFIED!=="YES"))fail("EXPLICIT_APPROVAL_BACKUP_REQUIRED");
 if(mode==="transfer"&&e.UQP_FIRST_AUTH_ROTATION_PLANNED!=="YES")fail("JWT_ROTATION_PLAN_REQUIRED");
 const port=Number(e.UQP_FIRST_CONNECT_PORT??"1433");if(!Number.isInteger(port)||port<1||port>65535)fail("INVALID_PORT");
 const pool=await new sql.ConnectionPool({server:e.UQP_FIRST_CONNECT_HOST,port,user:t.login,password:e.UQP_FIRST_INSTALL_PASSWORD,database:t.database,options:{encrypt:true,trustServerCertificate:e.UQP_FIRST_TRUST_CERTIFICATE==="YES"},requestTimeout:120000,pool:{min:0,max:2}}).connect();
 try{
  if(mode==="preflight"){await attest(pool.request(),t);await empty(pool.request());console.log("UQP_FIRST_EMPTY_TARGET_READY");}
  else if(mode==="initialize")console.log("UQP_FIRST_INITIALIZE_PASS:ledger="+await initializeFresh(pool,t));
  else console.log("UQP_FIRST_ACCOUNTS_PASS:"+JSON.stringify(await transferAccounts(pool,t,e.UQP_FIRST_SOURCE_DB??"",e.UQP_FIRST_ADMIN_USERNAME??"")));
 }finally{await pool.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e instanceof Error&&/^[A-Z0-9_:.-]+$/i.test(e.message)?e.message:"UQP_FIRST_PROVISIONING_FAILED");process.exitCode=1;});
 OR SUBSTRING(PasswordHash,8,53) COLLATE Latin1_General_100_BIN2 LIKE N'%[^./A-Za-z0-9]%'))) THROW 51999,'SOURCE_ACCOUNTS_REQUIRE_REVIEW',1;\n"+
   "IF EXISTS(SELECT Username FROM #UqpIdentity GROUP BY Username HAVING COUNT(*)>1) THROW 51999,'SOURCE_USERNAME_COLLISION',1;\n"+
   "IF (SELECT COUNT(*) FROM #UqpIdentity WHERE Username=@admin AND IsActive=1 AND AuthProvider=N'LOCAL')<>1 THROW 51999,'ADMIN_NOT_ELIGIBLE',1;\n"+
   "IF (SELECT COUNT(*) FROM uqp.Role WHERE Code=N'SYSTEM_ADMIN' AND IsActive=1 AND IsSystem=1)<>1 THROW 51999,'SYSTEM_ROLE_NOT_READY',1;\n"+
   "INSERT uqp.AppUser(Username,DisplayName,PasswordHash,AuthProvider,IsActive) SELECT Username,DisplayName,PasswordHash,AuthProvider,IsActive FROM #UqpIdentity;\n"+
   "IF EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser) OR EXISTS(SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM uqp.AppUser EXCEPT SELECT CONVERT(varbinary(200),Username),CONVERT(varbinary(400),DisplayName),CONVERT(varbinary(510),PasswordHash),CONVERT(varbinary(60),AuthProvider),IsActive FROM #UqpIdentity) THROW 51999,'ACCOUNT_COPY_MISMATCH',1;\n"+
   "INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username=@admin AND r.Code=N'SYSTEM_ADMIN';\n"+
   "IF (SELECT COUNT(*) FROM uqp.UserRole)<>1 THROW 51999,'ADMIN_MAPPING_MISMATCH',1;\n"+
   "SELECT COUNT(*) AccountCount,COALESCE(SUM(CASE WHEN IsActive=0 THEN 1 ELSE 0 END),0) InactiveCount,(SELECT COUNT(*) FROM uqp.UserRole) AdminCount FROM uqp.AppUser; DROP TABLE #UqpIdentity;");
  const counts=result.recordset?.[0];if(!counts||counts.AdminCount!==1||counts.AccountCount<1)fail("ACCOUNT_TRANSFER_VERIFICATION_FAILED");
  await tx.commit();return counts;
 }catch(e){if(!aborted)await tx.rollback().catch(()=>undefined);throw new Error("ACCOUNT_TRANSFER_FAILED_REVIEW_TARGET",{cause:e});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0] as Mode;
 if(!["preflight","initialize","transfer"].includes(mode)||args.length!==(mode==="preflight"?1:2)||mode!=="preflight"&&args[1]!=="--confirm")fail("EXPLICIT_MODE_REQUIRED");
 const e=process.env,t:Target={server:e.UQP_FIRST_EXPECTED_SERVER??"",database:e.UQP_FIRST_TARGET_DB??"",login:e.UQP_FIRST_INSTALL_LOGIN??""};
 requireTarget(t);
 if(!e.UQP_FIRST_CONNECT_HOST||!e.UQP_FIRST_INSTALL_PASSWORD)fail("EXPLICIT_CONNECTION_REQUIRED");
 if(mode!=="preflight"&&(e.UQP_FIRST_APPROVAL!=="I_APPROVE_NEW_DATABASE_ONLY"||e.UQP_FIRST_BACKUP_VERIFIED!=="YES"))fail("EXPLICIT_APPROVAL_BACKUP_REQUIRED");
 if(mode==="transfer"&&e.UQP_FIRST_AUTH_ROTATION_PLANNED!=="YES")fail("JWT_ROTATION_PLAN_REQUIRED");
 const port=Number(e.UQP_FIRST_CONNECT_PORT??"1433");if(!Number.isInteger(port)||port<1||port>65535)fail("INVALID_PORT");
 const pool=await new sql.ConnectionPool({server:e.UQP_FIRST_CONNECT_HOST,port,user:t.login,password:e.UQP_FIRST_INSTALL_PASSWORD,database:t.database,options:{encrypt:true,trustServerCertificate:e.UQP_FIRST_TRUST_CERTIFICATE==="YES"},requestTimeout:120000,pool:{min:0,max:2}}).connect();
 try{
  if(mode==="preflight"){await attest(pool.request(),t);await empty(pool.request());console.log("UQP_FIRST_EMPTY_TARGET_READY");}
  else if(mode==="initialize")console.log("UQP_FIRST_INITIALIZE_PASS:ledger="+await initializeFresh(pool,t));
  else console.log("UQP_FIRST_ACCOUNTS_PASS:"+JSON.stringify(await transferAccounts(pool,t,e.UQP_FIRST_SOURCE_DB??"",e.UQP_FIRST_ADMIN_USERNAME??"")));
 }finally{await pool.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e instanceof Error&&/^[A-Z0-9_:.-]+$/i.test(e.message)?e.message:"UQP_FIRST_PROVISIONING_FAILED");process.exitCode=1;});
