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
