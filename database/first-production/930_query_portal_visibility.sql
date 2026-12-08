IF @@TRANCOUNT<>1 OR DB_NAME() NOT LIKE N'%[_]Fresh[_]%' OR USER_ID()<>1 OR CONVERT(int,SERVERPROPERTY('ProductMajorVersion'))<>15
 THROW 51999,'FRESH_INSTALL_OWNED_TARGET_REQUIRED',1;
IF OBJECT_ID(N'uqp.QueryDefinition', N'U') IS NULL
    THROW 51930, 'QUERY_PORTAL_BASELINE_REQUIRED', 1;
-- Fresh-install DDL only. Run through firstProductionProvisioning.ts; never directly.
-- Target and transaction owned by the installer; original schema checks retained.
IF COL_LENGTH(N'uqp.QueryDefinition', N'ShowInPortal') IS NULL
        ALTER TABLE uqp.QueryDefinition ADD ShowInPortal BIT NOT NULL
            CONSTRAINT DF_QueryDefinition_ShowInPortal DEFAULT (1) WITH VALUES;
    IF NOT EXISTS (
        SELECT 1 FROM sys.columns c
        INNER JOIN sys.default_constraints d ON c.default_object_id=d.object_id
        WHERE c.object_id=OBJECT_ID(N'uqp.QueryDefinition',N'U')
          AND c.name=N'ShowInPortal' AND c.system_type_id=104 AND c.user_type_id=104
          AND c.is_nullable=0 AND c.is_computed=0
          AND REPLACE(REPLACE(REPLACE(d.definition,N'(',N''),N')',N''),N' ',N'')=N'1'
    )
        THROW 51930, 'QUERY_PORTAL_SCHEMA_MISMATCH', 1;
