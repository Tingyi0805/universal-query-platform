IF @@TRANCOUNT<>1 OR DB_NAME() NOT LIKE N'%[_]Fresh[_]%' OR USER_ID()<>1 OR CONVERT(int,SERVERPROPERTY('ProductMajorVersion'))<>15
 THROW 51999,'FRESH_INSTALL_OWNED_TARGET_REQUIRED',1;
IF ISNULL(COL_LENGTH(N'uqp.UserPinQueryDefault',N'ExecutionMode'),-1)<>32
 OR ISNULL(COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'ExecutionMode'),-1)<>32
 THROW 51933,'PIN_QUERY_FONT_932_REQUIRED',1;
-- Fresh-install DDL only. Run through firstProductionProvisioning.ts; never directly.
-- Target and transaction owned by the installer; original schema checks retained.
IF COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'FontSize') IS NULL
  ALTER TABLE uqp.WorkstationPinQueryDefault ADD FontSize NVARCHAR(16) NOT NULL
   CONSTRAINT DF_WorkstationPinQueryDefault_FontSize DEFAULT N'medium' WITH VALUES;
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'CK_WorkstationPinQueryDefault_FontSize')
  EXEC(N'ALTER TABLE uqp.WorkstationPinQueryDefault WITH CHECK ADD CONSTRAINT CK_WorkstationPinQueryDefault_FontSize CHECK (FontSize COLLATE Latin1_General_100_BIN2 IN (N''small'',N''medium'',N''large'',N''extra-large''))');
 IF NOT EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'FontSize' AND max_length=32 AND system_type_id=231 AND is_nullable=0)
 OR NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'CK_WorkstationPinQueryDefault_FontSize' AND is_disabled=0 AND is_not_trusted=0)
 THROW 51933,'PIN_QUERY_FONT_SCHEMA_MISMATCH',1;
