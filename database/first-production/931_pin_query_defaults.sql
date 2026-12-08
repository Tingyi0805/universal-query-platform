-- Fresh-install DDL only. Run through firstProductionProvisioning.ts; never directly.
-- Target and transaction owned by the installer; original schema checks retained.
IF OBJECT_ID(N'uqp.UserPinQueryDefault',N'U') IS NULL
 BEGIN
  CREATE TABLE uqp.UserPinQueryDefault (
   UserId BIGINT NOT NULL PRIMARY KEY,
   QueryDefinitionId BIGINT NOT NULL,
   UpdatedAtUtc DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
   CONSTRAINT FK_UserPinQueryDefault_User FOREIGN KEY(UserId) REFERENCES uqp.AppUser(Id) ON DELETE CASCADE,
   CONSTRAINT FK_UserPinQueryDefault_Query FOREIGN KEY(QueryDefinitionId) REFERENCES uqp.QueryDefinition(Id) ON DELETE CASCADE
  );
 END;
 IF OBJECT_ID(N'uqp.WorkstationPinQueryDefault',N'U') IS NULL
 BEGIN
  CREATE TABLE uqp.WorkstationPinQueryDefault (
   WorkstationId BIGINT NOT NULL PRIMARY KEY,
   QueryDefinitionId BIGINT NULL,
   PreferenceMode NVARCHAR(20) NOT NULL,
   Revision INT NOT NULL,
   UpdatedAtUtc DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
   CONSTRAINT CK_WorkstationPinQueryDefault_Mode CHECK (PreferenceMode IN (N'PERSONAL_FIRST',N'DEVICE_FIRST',N'FIXED')),
   CONSTRAINT CK_WorkstationPinQueryDefault_Revision CHECK (Revision>0),
   CONSTRAINT FK_WorkstationPinQueryDefault_Station FOREIGN KEY(WorkstationId) REFERENCES uqp.SharedWorkstation(Id) ON DELETE CASCADE,
   CONSTRAINT FK_WorkstationPinQueryDefault_Query FOREIGN KEY(QueryDefinitionId) REFERENCES uqp.QueryDefinition(Id) ON DELETE SET NULL
  );
 END;
 IF ISNULL(COL_LENGTH(N'uqp.UserPinQueryDefault',N'QueryDefinitionId'),-1)<>8
 OR ISNULL(COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'QueryDefinitionId'),-1)<>8
 OR ISNULL(COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'PreferenceMode'),-1)<>40
 OR ISNULL(COL_LENGTH(N'uqp.WorkstationPinQueryDefault',N'Revision'),-1)<>4
 OR NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'uqp.WorkstationPinQueryDefault') AND name=N'CK_WorkstationPinQueryDefault_Mode' AND is_disabled=0 AND is_not_trusted=0)
    THROW 51931,'PIN_DEFAULTS_SCHEMA_MISMATCH',1;
