// Real SQL acceptance: only a synthetic database in the already-disposable D1 CI container.
import sql from "mssql";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createWorkstationQueryDefaults,resolveQueryDefault} from "../modules/auth/workstationQueryDefaults.js";
import {readPinSessionPolicy} from "../modules/auth/workstationSessionPolicy.repository.js";

export async function verify931(admin:sql.ConnectionPool,config:sql.config,machine:string){
 if(process.env.UQP_D1_SCOPE!=="DISPOSABLE_ONLY"||!/^uqp-d1-[a-f0-9]{12}$/.test(machine)||machine!==process.env.UQP_D1_CONTAINER_NAME||
 Object.keys(process.env).some(k=>k.startsWith("PLATFORM_DB_")||k==="DOTENV_CONFIG_PATH"))throw Error("PIN_931_DISPOSABLE_TARGET_REQUIRED");
 const identity=(await admin.request().query("SELECT CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) AS Machine,DB_NAME() AS Db")).recordset[0];
 assert.equal(identity.Machine,machine);assert.equal(identity.Db,"master");
 const name="UQP_D1_PIN931_"+randomBytes(6).toString("hex");let db:sql.ConnectionPool|undefined,created=false;
 try{
  await admin.request().query(`CREATE DATABASE [${name}]`);created=true;
  db=await new sql.ConnectionPool({...config,database:name,pool:{max:5,min:0}}).connect();
  const query=(text:string)=>db!.request().query(text);
  const location=(await query("SELECT DB_NAME() AS Db,CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) AS Machine")).recordset[0];assert.equal(location.Db,name);assert.equal(location.Machine,machine);
  const source=await readFile(new URL("../../../tools/operator/931_Existing_UQP_TestDB_PinQueryDefaults.sql.txt",import.meta.url),"utf8");
  await assert.rejects(db.request().batch(source));
  await query("CREATE SCHEMA uqp");
  await query(`
    CREATE TABLE uqp.AppUser(Id bigint NOT NULL PRIMARY KEY,IsActive bit NOT NULL);
    CREATE TABLE uqp.Role(Id bigint NOT NULL PRIMARY KEY,Code nvarchar(100) NOT NULL,IsActive bit NOT NULL);
    CREATE TABLE uqp.UserRole(UserId bigint NOT NULL,RoleId bigint NOT NULL,PRIMARY KEY(UserId,RoleId));
    CREATE TABLE uqp.SharedWorkstation(Id bigint NOT NULL PRIMARY KEY,PurposeCode nvarchar(20) NOT NULL,RetiredAtUtc datetime2 NULL,SwitchVersion bigint NOT NULL,CredentialVersion int NOT NULL);
    CREATE TABLE uqp.QueryDefinition(Id bigint NOT NULL PRIMARY KEY,Code nvarchar(100) NOT NULL,Name nvarchar(200) NOT NULL,IsPublished bit NOT NULL,IsActive bit NOT NULL,IsArchived bit NOT NULL,ShowInPortal bit NOT NULL);
    CREATE TABLE uqp.SystemSetting(SettingKey nvarchar(100) NOT NULL PRIMARY KEY,SettingValue nvarchar(1000),Description nvarchar(1000),UpdatedAtUtc datetime2);
    CREATE TABLE uqp.SharedWorkstationSession(Id bigint NOT NULL PRIMARY KEY,WorkstationId bigint NOT NULL,AuthMethod nvarchar(20),RevokedAtUtc datetime2 NULL);
    INSERT uqp.SharedWorkstationSession VALUES(1,10,N'PIN',NULL),(2,11,N'PIN',NULL);
    CREATE TABLE uqp.AuditLog(Id bigint IDENTITY PRIMARY KEY,EventType nvarchar(50),EventCategory nvarchar(20),IsImportant bit,UserId bigint,Status nvarchar(20),ParametersJson nvarchar(max),CompletedAtUtc datetime2);
    INSERT uqp.AppUser VALUES(1,1),(2,1),(3,1);
    INSERT uqp.Role VALUES(1,N'SYSTEM_ADMIN',1);
    INSERT uqp.UserRole VALUES(1,1);
    INSERT uqp.SharedWorkstation VALUES(10,N'SHARED_QUERY',NULL,0,4),(11,N'SHARED_QUERY',NULL,0,4);
    INSERT uqp.QueryDefinition VALUES(4,N'Q4',N'Synthetic four',1,1,0,1),(5,N'Q5',N'Synthetic five',1,1,0,1),(6,N'Q6',N'Hidden',1,1,0,0);`);
  const prefs=createWorkstationQueryDefaults(async()=>db!);
  assert.equal((await prefs.read(10,2)).available,false);
  const guard="IF @@SERVERNAME <> N'EINOV-VPN' OR DB_NAME() <> N'UniversalQueryPlatform'";
  assert.equal(source.split(guard).length,2);
  const ddl=source.replace(guard,()=>`IF CONVERT(nvarchar(128),SERVERPROPERTY('MachineName'))<>N'${machine}' OR DB_NAME()<>N'${name}'`);
  await db.request().batch(ddl);
  const source932=await readFile(new URL("../../../tools/operator/932_Existing_UQP_TestDB_PinQueryExecution.sql.txt",import.meta.url),"utf8");
  await assert.rejects(db.request().batch(source932));
  assert.equal(source932.split(guard).length,2);
  const ddl932=source932.replace(guard,()=>`IF CONVERT(nvarchar(128),SERVERPROPERTY('MachineName'))<>N'${machine}' OR DB_NAME()<>N'${name}'`);
  await query("INSERT uqp.UserPinQueryDefault(UserId,QueryDefinitionId) VALUES(2,5)");
  await db.request().batch(ddl932);
  const source933=await readFile(new URL("../../../tools/operator/933_Existing_UQP_TestDB_PinQueryFont.sql.txt",import.meta.url),"utf8");
  await assert.rejects(db.request().batch(source933));
  assert.equal(source933.split(guard).length,2);
  const ddl933=source933.replace(guard,()=>`IF CONVERT(nvarchar(128),SERVERPROPERTY('MachineName'))<>N'${machine}' OR DB_NAME()<>N'${name}'`);
  await query("INSERT uqp.WorkstationPinQueryDefault(WorkstationId,QueryDefinitionId,PreferenceMode,Revision,ExecutionMode) VALUES(11,NULL,N'PERSONAL_FIRST',1,N'MANUAL')");
  await db.request().batch(ddl933);
  assert.equal((await prefs.read(11,2)).device.fontSize,"medium");
  assert.equal((await prefs.read(10,2)).personalQueryId,5);
  assert.equal((await prefs.read(10,2)).personalExecutionMode,"MANUAL");
  assert.equal((await prefs.read(10,2)).available,true);
  await assert.rejects(prefs.adminSave(10,2,{mode:"FIXED",queryId:4,expectedRevision:0}),/WORKSTATION_PIN_ADMIN_REQUIRED/);
  await assert.rejects(prefs.adminSave(10,1,{mode:"FIXED",queryId:6,expectedRevision:0}),/PIN_DEFAULTS_QUERY_INVALID/);
  assert.deepEqual((await prefs.adminRead(10,1)).queries.map(q=>q.id).sort(),[4,5]);
  await prefs.adminSave(10,1,{mode:"PERSONAL_FIRST",queryId:4,expectedRevision:0,executionMode:"EXECUTE",fontSize:"extra-large",idleSeconds:300});
  assert.equal((await prefs.adminRead(10,1)).device.idleSeconds,300);
  assert.equal((await readPinSessionPolicy(db.request(),10)).idleSeconds,300);
  assert.equal((await readPinSessionPolicy(db.request(),11)).idleSeconds,180);
  assert.deepEqual((await query("SELECT Id FROM uqp.SharedWorkstationSession WHERE RevokedAtUtc IS NOT NULL")).recordset.map(r=>Number(r.Id)),[1]);
  await prefs.savePersonal(2,5,async()=>{},"HIERARCHY");
  assert.equal(resolveQueryDefault(await prefs.read(10,2),[4,5]).defaultExecutionMode,"HIERARCHY");
  assert.equal(resolveQueryDefault(await prefs.read(10,3),[4,5]).defaultExecutionMode,"EXECUTE");
  await db.request().batch(ddl932);
  await db.request().batch(ddl933);
  assert.equal((await prefs.adminRead(10,1)).device.fontSize,"extra-large");
  assert.equal(resolveQueryDefault(await prefs.read(10,2),[4,5]).deviceFontSize,"extra-large");
  assert.equal(resolveQueryDefault(await prefs.read(11,2),[4,5]).deviceFontSize,"medium");
  assert.equal((await prefs.read(10,2)).personalExecutionMode,"HIERARCHY");
  assert.equal(resolveQueryDefault(await prefs.read(10,2),[4,5]).defaultQueryId,5);
  assert.equal(resolveQueryDefault(await prefs.read(11,2),[4,5]).defaultQueryId,5);
  assert.equal(resolveQueryDefault(await prefs.read(10,3),[4,5]).defaultQueryId,4);
  await assert.rejects(prefs.adminSave(10,1,{mode:"FIXED",queryId:4,expectedRevision:0}),/PIN_DEFAULTS_REVISION_STALE/);
  await prefs.adminSave(10,1,{mode:"FIXED",queryId:4,expectedRevision:1,idleSeconds:null});
  assert.equal((await readPinSessionPolicy(db.request(),10)).idleSeconds,180);
  assert.equal((await prefs.readDevice(10)).fontSize,"extra-large");
  assert.equal(resolveQueryDefault(await prefs.read(10,2),[5]).defaultQueryId,null);
  await db.request().batch(ddl);assert.equal((await prefs.read(10,2)).personalQueryId,5);
  await query("UPDATE uqp.QueryDefinition SET ShowInPortal=0 WHERE Id=4");
  assert.equal((await prefs.readDevice(10)).queryId,null);
  await query("DELETE FROM uqp.QueryDefinition WHERE Id=4");
  assert.equal((await prefs.readDevice(10)).mode,"FIXED");
  await query("DELETE FROM uqp.QueryDefinition WHERE Id=5");
  assert.equal((await prefs.read(10,2)).personalQueryId,null);
  const preserved=(await query("SELECT SwitchVersion,CredentialVersion FROM uqp.SharedWorkstation WHERE Id=10")).recordset[0];
  assert.equal(String(preserved.SwitchVersion),"0");assert.equal(preserved.CredentialVersion,4);
  assert.equal((await query("SELECT COUNT(*) AS N FROM uqp.AuditLog")).recordset[0].N,2);
  console.log("PIN_QUERY_DEFAULTS_931_DISPOSABLE_SQL_PASS");
 }finally{
  await db?.close();if(created)await admin.request().query(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`);
 }
}
