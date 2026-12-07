import sql from "mssql";
import { getPlatformDbPool } from "../../config/database.js";
import { env } from "../../config/env.js";
import { parseOpaqueToken } from "./workstationCookies.js";
import { hashDeviceSecret } from "./workstationCredential.service.js";
import { allowedWorkstationUserSql } from "./workstationSession.repository.js";
import { parsePinPepper } from "./pinVerifier.js";

export const workstationRosterPageSize=24;
export type WorkstationRoster={workstation:{code:string;name:string};pinLength:number;users:{username:string;displayName:string}[];page:number;hasNext:boolean};
const defaults={enabled:()=>env.WORKSTATION_PIN_RUNTIME,getPool:getPlatformDbPool,pepper:()=>parsePinPepper(env.WORKSTATION_PIN_PEPPER_ID,env.WORKSTATION_PIN_PEPPER)};
/** Device-authenticated roster: no user IDs, hashes, roles, PINs, or other staff
 * attributes leave the DB. Exact live device credential and grant checks are in
 * the roster statement; the login service independently revalidates eligibility. */
export function createWorkstationRosterReader(deps=defaults){
 return async(value:string,search:string,page:number):Promise<WorkstationRoster|null>=>{
  const parsed=parseOpaqueToken(value);
  if(!deps.enabled()||!parsed||typeof search!=="string"||search.length>80||!Number.isInteger(page)||page<1||page>1000)return null;
  const pool=await deps.getPool();if(!pool)throw Error("PIN_RUNTIME_NOT_CONFIGURED");
  const prefix="$uqp-scrypt$1$"+deps.pepper().id+"$";
  const rows=(await pool.request().input("credentialId",sql.UniqueIdentifier,parsed.id)
   .input("secretHash",sql.VarBinary(32),hashDeviceSecret(parsed.secret))
   .input("prefix",sql.NVarChar(64),prefix).input("search",sql.NVarChar(80),search.trim())
   .input("offset",sql.Int,(page-1)*workstationRosterPageSize).input("limit",sql.Int,workstationRosterPageSize+1).query(`
    SELECT w.WorkstationCode,w.DisplayName AS WorkstationName,q.PinLength,eligible.Username,eligible.DisplayName
    FROM uqp.SharedWorkstationCredential c JOIN uqp.SharedWorkstation w ON w.Id=c.WorkstationId
    CROSS JOIN uqp.QuickPinPolicy q
    OUTER APPLY (
     SELECT u.Username,u.DisplayName FROM uqp.AppUser u
     JOIN uqp.UserQuickPin p ON p.UserId=u.Id AND p.IsEnabled=1
     WHERE u.IsActive=1 AND u.AuthProvider=N'LOCAL' AND ${allowedWorkstationUserSql}
      AND LEFT(p.PinHash,LEN(@prefix)) COLLATE Latin1_General_100_BIN2=@prefix COLLATE Latin1_General_100_BIN2
      AND (@search=N'' OR CHARINDEX(@search,u.DisplayName)>0 OR CHARINDEX(@search,u.Username)>0)
     ORDER BY u.DisplayName,u.Id OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    ) eligible
    WHERE c.Id=@credentialId AND c.SecretHash=@secretHash AND c.IsRevoked=0
     AND c.CredentialVersion=w.CredentialVersion AND w.IsActive=1 AND w.PinLoginEnabled=1
     AND w.RetiredAtUtc IS NULL AND w.PurposeCode=N'SHARED_QUERY' AND q.Id=1
    ORDER BY eligible.DisplayName,eligible.Username;`)).recordset;
  if(!rows.length)return null;
  const row=rows[0],pinLength=Number(row.PinLength);
  if(!Number.isInteger(pinLength)||pinLength<4||pinLength>12||typeof row.WorkstationCode!=="string"||typeof row.WorkstationName!=="string")throw Error("PIN_POLICY_INVALID");
  const users=rows.filter(r=>typeof r.Username==="string"&&typeof r.DisplayName==="string").map(r=>({username:r.Username as string,displayName:r.DisplayName as string}));
  return {workstation:{code:row.WorkstationCode,name:row.WorkstationName},pinLength,users:users.slice(0,workstationRosterPageSize),page,hasNext:users.length>workstationRosterPageSize};
 };
}
export const readWorkstationRoster=createWorkstationRosterReader();
