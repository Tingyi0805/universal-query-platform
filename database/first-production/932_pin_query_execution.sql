IF @@TRANCOUNT<>1 OR DB_NAME() NOT LIKE N'%[_]Fresh[_]%' OR USER_ID()<>1 OR CONVERT(int,SERVERPROPERTY('ProductMajorVersion'))<>15
 THROW 51999,'FRESH_INSTALL_OWNED_TARGET_REQUIRED',1;
IF OBJECT_ID(N'uqp.UserPinQueryDefault',N'U') IS NULL
 OR OBJECT_ID(N'uqp.WorkstationPinQueryDefault',N'U') IS NULL
    THROW 51932,'PIN_QUERY_EXECUTION_931_REQUIRED',1;
-- Fresh-install DDL only. Run through firstProductionProvisioning.ts; never directly.
-- Target and transaction owned by the installer; original schema checks retained.
IF COL_LENGTH(N'uqp.UserPinQueryDefault',N'ExecutionMode') IS NULL
  ALTER TABLE uqp.UserPinQueryDefault ADD ExecutionMode NVARCHAR(16) NOT NULL
   CONSTRAINT DF_UserPinQueryDefault_ExecutionMode DEFAULT N'MANUAL' WITH VALUES;
 IF COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'ExecutionMode') IS NULL
  ALTER TABLE uqp.WorkstationPinQueryDefault ADD ExecutionMode NVARCHAR(16) NOT NULL
   CONSTRAINT DF_WorkstationPinQueryDefault_ExecutionMode DEFAULT N'MANUAL' WITH VALUES;
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'uqp.UserPinQueryDefault') AND name=N'CK_UserPinQueryDefault_ExecutionMode')
  EXEC(N'ALTER TABLE uqp.UserPinQueryDefault WITH CHECK ADD CONSTRAINT CK_UserPinQueryDefault_ExecutionMode CHECK (ExecutionMode IN (N''MANUAL'',N''EXECUTE'',N''HIERARCHY''))');
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'CK_WorkstationPinQueryDefault_ExecutionMode')
  EXEC(N'ALTER TABLE uqp.WorkstationPinQueryDefault WITH CHECK ADD CONSTRAINT CK_WorkstationPinQueryDefault_ExecutionMode CHECK (ExecutionMode IN (N''MANUAL'',N''EXECUTE'',N''HIERARCHY''))');
 IF (SELECT COUNT(*) FROM sys.columns WHERE object_id IN (OBJECT_ID(N'uqp.UserPinQueryDefault'),OBJECT_ID(N'uqp.WorkstationPinQueryDefault')) AND name=N'ExecutionMode' AND max_length=32 AND system_type_id=231 AND is_nullable=0)<>2
 OR (SELECT COUNT(*) FROM sys.check_constraints WHERE ((parent_object_id=OBJECT_ID(N'uqp.UserPinQueryDefault') AND name=N'CK_UserPinQueryDefault_ExecutionMode') OR (parent_object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'CK_WorkstationPinQueryDefault_ExecutionMode')) AND is_disabled=0 AND is_not_trusted=0)<>2
    THROW 51932,'PIN_QUERY_EXECUTION_SCHEMA_MISMATCH',1;
