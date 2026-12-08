/** CI-only actual first-production provisioning test. Uses synthetic accounts only. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import bcrypt from "bcryptjs";
import sql from "mssql";
import {initializeFresh,transferAccounts,expectedLedger} from "./firstProductionProvisioning.js";
const machine="uqp-first-provision-ci",target="UQP_Fresh_CI",source="UQP_IdentitySource_CI",port=14339;
const attestation={server:machine,database:target,login:"sa"};
let stage="PRECHECK";
async function main(){
 assert.equal(process.env.GITHUB_ACTIONS,"true");assert.equal(process.env.UQP_PROVISION_CI_ONLY,"YES");
 const password=process.env.UQP_PROVISION_CI_PASSWORD;assert.ok(password);
 const config:sql.config={server:"127.0.0.1",port,user:"sa",password,database:"master",options:{encrypt:true,trustServerCertificate:true},connectionTimeout:3000,requestTimeout:120000,pool:{min:0,max:2}};
 let master:sql.ConnectionPool|undefined;
 for(let n=0;n<45;n++){const attempt=new sql.ConnectionPool(config);try{master=await attempt.connect();break;}catch{await attempt.close().catch(()=>undefined);await new Promise(r=>setTimeout(r,1000));}}
 assert.ok(master);
 let dst:sql.ConnectionPool|undefined,src:sql.ConnectionPool|undefined;
 try{
  const id=(await master.request().query("SELECT @@SERVERNAME S,DB_NAME() D,ORIGINAL_LOGIN() L,CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) M,CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) V,DB_ID(N'"+target+"') T,DB_ID(N'"+source+"') O")).recordset[0];
  assert.deepEqual(id,{S:machine,D:"master",L:"sa",M:machine,V:15,T:null,O:null});
  await master.request().batch("CREATE DATABASE ["+target+"]; ALTER DATABASE ["+target+"] SET COMPATIBILITY_LEVEL=150; CREATE DATABASE ["+source+"]; ALTER DATABASE ["+source+"] SET COMPATIBILITY_LEVEL=150;");
  dst=await new sql.ConnectionPool({...config,database:target}).connect();
  src=await new sql.ConnectionPool({...config,database:source}).connect();
  stage="INIT";await assert.rejects(initializeFresh(dst,{...attestation,database:source}));
  assert.equal(await initializeFresh(dst,attestation),58);assert.equal(expectedLedger.length,58);
  await assert.rejects(initializeFresh(dst,attestation));console.log("UQP_PROVISION_INIT_PASS:58");
  stage="SOURCE";const ddl=await readFile(new URL("../../../database/migrations/001_platform_identity.sql",import.meta.url),"utf8");
  for(const batch of ddl.split(/^\s*GO\s*$/gim).map(s=>s.trim()).filter(Boolean))await src.request().batch(batch);
  const secret=randomBytes(24).toString("hex"),hash=await bcrypt.hash(secret,4);
  await src.request().input("hash",sql.NVarChar(255),hash).query("INSERT uqp.AppUser(Username,DisplayName,PasswordHash,IsActive) VALUES(N'ci-admin',N'管理者',@hash,1),(N'ci-reader',N'讀者',@hash,1),(N'ci-disabled',N'停用者',@hash,0); INSERT uqp.UserRole(UserId,RoleId) SELECT u.Id,r.Id FROM uqp.AppUser u CROSS JOIN uqp.Role r WHERE u.Username=N'ci-reader' AND r.Code=N'SYSTEM_ADMIN';");
  const count=async()=>Number((await dst!.request().query("SELECT COUNT(*) C FROM uqp.AppUser")).recordset[0].C);
  stage="REJECT";await assert.rejects(transferAccounts(dst,attestation,target,"ci-admin"));await assert.rejects(transferAccounts(dst,attestation,source,"ci-disabled"));assert.equal(await count(),0);
  await dst.request().batch("CREATE TRIGGER uqp.CI_BlockRole ON uqp.UserRole AFTER INSERT AS THROW 51999,'CI_ROLLBACK_PROBE',1;");
  try{await assert.rejects(transferAccounts(dst,attestation,source,"ci-admin"));assert.equal(await count(),0);}
  finally{await dst.request().batch("DROP TRIGGER uqp.CI_BlockRole");}
  stage="TRANSFER";const result=await transferAccounts(dst,attestation,source,"ci-admin");
  assert.deepEqual(result,{AccountCount:3,InactiveCount:1,AdminCount:1});
  const rows=(await dst.request().query("SELECT Username,DisplayName,PasswordHash,IsActive FROM uqp.AppUser ORDER BY Username")).recordset;
  assert.equal(rows.length,3);for(const row of rows)assert.ok(row.PasswordHash===hash&&await bcrypt.compare(secret,row.PasswordHash),"SYNTHETIC_PASSWORD_CHECK_FAILED");
  assert.equal(rows.find(r=>r.Username==="ci-admin")?.DisplayName,"管理者");
  assert.equal(rows.find(r=>r.Username==="ci-disabled")?.IsActive,false);
  const mapped=(await dst.request().query("SELECT u.Username,r.Code FROM uqp.UserRole ur JOIN uqp.AppUser u ON u.Id=ur.UserId JOIN uqp.Role r ON r.Id=ur.RoleId")).recordset;
  assert.deepEqual([...mapped],[{Username:"ci-admin",Code:"SYSTEM_ADMIN"}]);
  assert.equal((await src.request().query("SELECT COUNT(*) C FROM uqp.AppUser")).recordset[0].C,3);
  assert.equal((await src.request().query("SELECT COUNT(*) C FROM uqp.UserRole")).recordset[0].C,1);
  await assert.rejects(transferAccounts(dst,attestation,source,"ci-admin"));assert.equal(await count(),3);
  console.log("UQP_PROVISION_TRANSFER_PASS:3;INACTIVE=1;ADMIN=1;NO_OLD_ROLE;ROLLBACK_PASS;REPEAT_REJECTED");
 }finally{if(dst)await dst.close();if(src)await src.close();await master.close();}
}
main().catch(e=>{console.error("UQP_PROVISION_CI_FAILED:"+stage,e instanceof Error?e.message:"UNKNOWN",e instanceof Error&&e.cause instanceof Error?e.cause.message:"");process.exitCode=1;});
