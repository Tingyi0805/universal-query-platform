import {randomUUID,timingSafeEqual} from "node:crypto";
import sql from "mssql";
import {getPlatformDbPool} from "../../config/database.js";
import {env} from "../../config/env.js";
import {parseOpaqueToken} from "./workstationCookies.js";
import {createDeviceSecret,hashDeviceSecret,hashPairingSecret} from "./workstationCredential.service.js";
import {workstationPinSchemaSql} from "./workstationPinSchema.js";

/** Redeem the ten-minute, single-use pairing secret into an independent opaque
 * device cookie. The legacy credential schema is sufficient: a domain-separated
 * pairing hash cannot authenticate as a device hash. All writers share the
 * existing workstation configuration lock; audit failure rolls back redemption. */
export async function redeemWorkstationPairing(value:string):Promise<string|null>{
 const parsed=parseOpaqueToken(value);if(!env.WORKSTATION_PIN_RUNTIME||!parsed)return null;
 const pool=await getPlatformDbPool();if(!pool)throw Error("PIN_RUNTIME_NOT_CONFIGURED");
 const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  await new sql.Request(tx).query(`DECLARE @lock int;
   EXEC @lock=sys.sp_getapplock @Resource=N'uqp.workstation.config',@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=5000;
   IF @lock<0 THROW 51927,'PIN_CONFIG_BUSY',1;`);
  await new sql.Request(tx).query(workstationPinSchemaSql);
  const result=await new sql.Request(tx).input("id",sql.UniqueIdentifier,parsed.id).query(`
   SELECT c.SecretHash,c.WorkstationId,w.CredentialVersion FROM uqp.SharedWorkstationCredential c WITH(UPDLOCK,HOLDLOCK)
   JOIN uqp.SharedWorkstation w WITH(UPDLOCK,HOLDLOCK) ON w.Id=c.WorkstationId
   WHERE c.Id=@id AND c.IsRevoked=0 AND c.CredentialVersion=w.CredentialVersion
    AND c.CreatedAtUtc>DATEADD(SECOND,-600,SYSUTCDATETIME())
    AND w.IsActive=1 AND w.PinLoginEnabled=1 AND w.PurposeCode=N'SHARED_QUERY' AND w.RetiredAtUtc IS NULL;`);
  const row=result.recordset[0],expected=hashPairingSecret(parsed.secret);
  if(result.recordset.length!==1||!Buffer.isBuffer(row.SecretHash)||row.SecretHash.length!==expected.length||!timingSafeEqual(row.SecretHash,expected)){
   await tx.rollback();return null;
  }
  const deviceId=randomUUID(),secret=createDeviceSecret(),id=Number(row.WorkstationId),version=Number(row.CredentialVersion);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(version)||version<1)throw Error("PIN_PAIR_INVALID");
  await new sql.Request(tx).input("id",sql.BigInt,id).input("version",sql.Int,version)
   .input("deviceId",sql.UniqueIdentifier,deviceId).input("hash",sql.VarBinary(32),hashDeviceSecret(secret))
   .input("details",sql.NVarChar(sql.MAX),JSON.stringify({workstationId:id,pairingId:parsed.id,credentialId:deviceId})).query(`
   UPDATE uqp.SharedWorkstationCredential SET IsRevoked=1,RevokedAtUtc=SYSUTCDATETIME() WHERE WorkstationId=@id AND IsRevoked=0;
   UPDATE uqp.SharedWorkstationSession SET RevokedAtUtc=SYSUTCDATETIME() WHERE WorkstationId=@id AND RevokedAtUtc IS NULL;
   INSERT INTO uqp.SharedWorkstationCredential(Id,WorkstationId,SecretHash,CredentialVersion) VALUES(@deviceId,@id,@hash,@version);
   INSERT INTO uqp.AuditLog(EventType,EventCategory,IsImportant,Status,ParametersJson,CompletedAtUtc)
     VALUES(N'WORKSTATION_PIN_PAIRED',N'SECURITY',1,N'SUCCESS',@details,SYSUTCDATETIME());`);
  await tx.commit();return deviceId+"."+secret;
 }catch(error){await tx.rollback().catch(()=>undefined);throw error;}
}
