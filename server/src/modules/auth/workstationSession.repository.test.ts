import test from "node:test";
import assert from "node:assert/strict";
import type sql from "mssql";
import { createWorkstationSessions, pinIdleSeconds, pinAbsoluteSeconds } from "./workstationSession.repository.js";
import { pinSessionHash } from "./workstationCookies.js";
import { hashDeviceSecret } from "./workstationCredential.service.js";
const credential = `12345678-1234-4234-8234-123456789abc.${Buffer.alloc(32, 7).toString("base64url")}`;
const token = `12345678-1234-4234-8234-123456789abd.${Buffer.alloc(32, 8).toString("base64url")}`;
function fixture() {
  const state = { enabled: true, calls: 0, version: 1, generation: "9007199254740993", active: true, tokenVersion: 2, missing: false, accountId: "8",policy: null as null|{idleSeconds:number;absoluteSeconds:number}, deviceIdle:null as number|null,inputs:[] as {key:string;value:unknown}[] };
  const tx = {} as sql.Transaction;
  const request = () => {
    const req = { input: (key:string,_type:unknown,value:unknown) => {state.inputs.push({key,value});return req;}, query: async (text: string) => {
      state.calls++;
      if(text.includes("SettingKey=@stationPolicyKey"))return {recordset:state.deviceIdle===null?[]:[{SettingValue:String(state.deviceIdle)}]};
      if(text.includes("FROM uqp.SystemSetting"))return {recordset:state.policy?[{SettingValue:JSON.stringify(state.policy)}]:[]};
      return { recordset: state.missing ? [] : text.includes("AS AccountId") ? [{ AccountId: state.accountId }] : text.includes("c.SecretHash")
        ? [{ Id: 7, CredentialVersion: state.version, Generation: state.generation, SecretHash: hashDeviceSecret(credential.split(".")[1]!) }]
        : [{ UserId: 8, TokenVersion: 2, PinVersion: 3, Username: "synthetic", DisplayName: "Synthetic",
          SessionSecretHash: pinSessionHash(token, credential, 1, "9007199254740993") }] };
    } };
    return req as unknown as sql.Request;
  };
  const sessions = createWorkstationSessions({ enabled: () => state.enabled, getPool: async () => ({ request }) as unknown as sql.ConnectionPool,
    request: current => { assert.equal(current, tx); return request(); },
    userState: async (_user, current) => { assert.equal(current, tx); return { isActive: state.active, tokenVersion: state.tokenVersion,
      permissions: ["VIEW_QUERY", "EXECUTE_QUERY", "EXPORT_QUERY", "MANAGE_USERS"] }; },
  });
  return { state, sessions, tx };
}
test("PIN session returns only query permissions and preserves exact generation", async () => {
  const f = fixture(), actor = await f.sessions.read(token, credential, f.tx);
  assert.equal(actor?.generation, "9007199254740993"); assert.equal(actor?.authMethod, "PIN");
  assert.deepEqual(actor?.permissions, ["VIEW_QUERY", "EXECUTE_QUERY"]);
});
test("live credential version/generation and user TokenVersion/active changes invalidate old session", async () => {
  for (const mutation of [{ version: 2 }, { generation: "9007199254740994" }, { active: false }, { tokenVersion: 3 }, { missing: true }]) {
    const f = fixture(); Object.assign(f.state, mutation);
    assert.equal(await f.sessions.read(token, credential, f.tx), null);
  }
});
test("malformed tokens do not reach DB; disabled runtime rejects valid opaque credentials", async () => {
  const f = fixture();
  assert.equal(await f.sessions.read("invalid", credential, f.tx), null); assert.equal(f.state.calls, 0);
  f.state.enabled = false; await assert.rejects(f.sessions.read(token, credential, f.tx), /DISABLED/); assert.equal(f.state.calls, 0);
});
test("database-resolved account ID binds username aliases to one bucket; unknown identities are bounded opaque keys", async () => {
  const f = fixture();
  assert.equal(await f.sessions.accountBucketIdentity("Synthetic"), "user:8");
  assert.equal(await f.sessions.accountBucketIdentity("synthetic"), "user:8");
  f.state.missing = true;
  const unknown = await f.sessions.accountBucketIdentity("missing-synthetic-user");
  assert.match(unknown, /^missing:[a-f0-9]{64}$/); assert.ok(!unknown.includes("synthetic"));
});

test("PIN session idle and absolute lifetimes match approved policy", () => {
  assert.equal(pinIdleSeconds, 180);
  assert.equal(pinAbsoluteSeconds, 8 * 60 * 60);
});

test("configured session idle and absolute seconds flow to SQL and invalid policy fails closed",async()=>{
 const f=fixture();f.state.policy={idleSeconds:300,absoluteSeconds:3600};
 const actor=await f.sessions.read(token,credential,f.tx);assert.equal(actor?.idleSeconds,300);
 assert.ok(f.state.inputs.some(i=>i.key==="idleSeconds"&&i.value===300));
 await f.sessions.insert(token,credential,{workstationId:7,credentialVersion:1,generation:"9007199254740993"},{Id:8,TokenVersion:2,PinVersion:3},f.tx);
 assert.ok(f.state.inputs.some(i=>i.key==="absoluteSeconds"&&i.value===3600));
 f.state.policy={idleSeconds:9999,absoluteSeconds:3600};
 await assert.rejects(f.sessions.read(token,credential,f.tx),/PIN_SESSION_POLICY_INVALID/);
});

test("verified workstation idle override applies to session read and expiry, capped by absolute time",async()=>{
 const f=fixture();f.state.policy={idleSeconds:180,absoluteSeconds:300};f.state.deviceIdle=600;
 const actor=await f.sessions.read(token,credential,f.tx);assert.equal(actor?.idleSeconds,300);
 assert.ok(f.state.inputs.some(i=>i.key==="stationPolicyKey"&&i.value==="WORKSTATION_PIN_IDLE_SECONDS:7"));
 f.state.deviceIdle=120;assert.equal((await f.sessions.read(token,credential,f.tx))?.idleSeconds,120);
 f.state.deviceIdle=999;await assert.rejects(f.sessions.read(token,credential,f.tx),/PIN_DEVICE_IDLE_INVALID/);
});
