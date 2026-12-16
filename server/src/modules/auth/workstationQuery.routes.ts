import { Router, type Request } from "express";
import type sql from "mssql";
import {z} from "zod";
import {fullscreenValueSchema} from "./workstationFullscreenPolicy.js";
import {refreshSecondsSchema} from "./workstationRefreshPolicy.js";
import {workstationQueryDefaults,emptyQueryDefaults,resolveQueryDefault,assertFixedQueryDefault,executionModes} from "./workstationQueryDefaults.js";
import { QueryDeliveryError, type RuntimeIdentity } from "../queryDefinition/queryDelivery.js";
import { createQueryRuntimeRouter, defaultQueryRuntimeDependencies } from "../queryDefinition/queryRuntime.routes.js";
import { workstationSessions } from "./workstationSession.repository.js";
import { readOpaqueCookie, credentialCookie, sessionCookie } from "./workstationCookies.js";
import { createManagerApprovedQueryDelivery } from "../queryDefinition/queryManagerApprovedDelivery.js";
import { DatasetDeliverySnapshotError } from "../dataset/datasetDeliveryPolicy.repository.js";
import { createQueryHierarchyRouter,hierarchyRouteDependencies } from "../queryDefinition/queryHierarchy.routes.js";
import { pinQueryHierarchyService } from "../queryDefinition/queryHierarchy.service.js";

export function createWorkstationQueryRouter(sessions = workstationSessions,
  deps = defaultQueryRuntimeDependencies,
  managerDelivery = deps === defaultQueryRuntimeDependencies ? createManagerApprovedQueryDelivery(undefined,true) : undefined,
  hierarchyDeps = {...hierarchyRouteDependencies,service:pinQueryHierarchyService},
  preferences = sessions===workstationSessions && deps===defaultQueryRuntimeDependencies ? workstationQueryDefaults : undefined) {
  const router = Router();
  const readActor = async (req: Request, tx?: sql.Transaction) => {
    const credential = readOpaqueCookie(req.headers.cookie, credentialCookie), token = readOpaqueCookie(req.headers.cookie, sessionCookie);
    const actor = credential && token ? await sessions.read(token, credential, tx) : null;
    if (!actor) throw new QueryDeliveryError("PIN_SESSION_INVALID", 401);
    return actor;
  };
  const identity = async (req: Request, tx?: sql.Transaction): Promise<RuntimeIdentity> => {
    const actor=await readActor(req,tx);
    const root=/^\/(\d+)(?:\/|$)/.exec(req.path);
    const device=root&&preferences?await preferences.readDevice(actor.workstationId,tx):null;
    if(root&&device)assertFixedQueryDefault(device,Number(root[1]));
    return { userId: actor.userId, tokenVersion: actor.tokenVersion, permissions: actor.permissions,
      pinSession: { sessionId: actor.sessionId, generation: actor.generation, credentialVersion: actor.credentialVersion, pinVersion: actor.pinVersion },pinIdleSeconds:actor.idleSeconds,pinPagePolicy:device?.pagePolicy };
  };
  const delivery = deps.delivery;
  const openView=(id:number,req:Request)=>{
    const verify=(tx?:sql.Transaction)=>identity(req,tx);
    return delivery.open(id,"VIEW",verify).catch(error=>{
      if(error instanceof DatasetDeliverySnapshotError&&error.code==="DATASET_DELIVERY_POLICY_UNCONFIRMED"&&managerDelivery)return managerDelivery.open(id,"VIEW",verify);
      throw error;
    });
  };
  router.get("/", async (req, res, next) => {
    try {
      const actor = await identity(req);
      const binding=await readActor(req);
      if(binding.sessionId!==actor.pinSession?.sessionId)throw new QueryDeliveryError("PIN_SESSION_INVALID",401);
      const prefs=preferences?await preferences.read(binding.workstationId,actor.userId):emptyQueryDefaults();
      const queries = await deps.listAccessibleQueries(actor.userId);
      const safe: { id: number; code: string; name: string }[] = [];
      const contexts: {revalidate:(tx?:sql.Transaction)=>Promise<void>}[] = [];
      for (const query of queries) {
        if(query.showInPortal===false||(prefs.device.mode==="FIXED"&&prefs.device.queryId!==query.id))continue;
        try {
          const context = await openView(query.id,req);
          if (context.actor.pinSession?.sessionId !== actor.pinSession?.sessionId) throw new QueryDeliveryError("PIN_SESSION_INVALID", 401);
          safe.push({ id: context.query.id, code: context.query.code, name: context.query.name });
          contexts.push(context);
        } catch (error) {
          if(error instanceof DatasetDeliverySnapshotError&&error.code==="DATASET_DELIVERY_POLICY_UNCONFIRMED")continue;
          if (!(error instanceof QueryDeliveryError) || (error.status !== 403 && !["QUERY_WHOLE_RESULT_APPROVAL_REQUIRED","MANAGER_PREVIEW_APPROVAL_REQUIRED","WHOLE_RESULT_APPROVAL_STALE","MANAGER_PREVIEW_LEGACY_PROTECTION_REQUIRED"].includes(error.code))) throw error;
        }
      }
      for (const context of contexts) await context.revalidate();
      const current = await identity(req);
      if (JSON.stringify(current) !== JSON.stringify(actor)) throw new QueryDeliveryError("PIN_SESSION_INVALID", 401);
      if(preferences){const latest=await preferences.read(binding.workstationId,actor.userId);if(JSON.stringify(latest)!==JSON.stringify(prefs))throw new QueryDeliveryError("PIN_DEFAULTS_CHANGED",409);}
      res.json({ queries: safe,workstationId:binding.workstationId,defaults:resolveQueryDefault(prefs,safe.map(q=>q.id)) });
    } catch (error) { next(error); }
  });
  router.put("/default",async(req,res,next)=>{
    try{
      const input=z.object({queryId:z.number().int().positive().safe().nullable(),executionMode:z.enum(executionModes).default("MANUAL")}).strict().safeParse(req.body);
      if(!input.success){res.status(400).json({error:{code:"VALIDATION_ERROR"}});return;}
      if(!preferences){res.status(503).json({error:{code:"PIN_DEFAULTS_SCHEMA_REQUIRED"}});return;}
      const actor=await readActor(req);
      const queryId=input.data.queryId,executionMode=queryId===null?"MANUAL":input.data.executionMode;
      const same=(current:typeof actor)=>current.sessionId===actor.sessionId&&current.userId===actor.userId&&current.generation===actor.generation&&current.credentialVersion===actor.credentialVersion&&current.tokenVersion===actor.tokenVersion&&current.pinVersion===actor.pinVersion;
      const check=async(tx?:sql.Transaction)=>{
        const live=await readActor(req,tx);
        if(!same(live))throw new QueryDeliveryError("PIN_SESSION_INVALID",401);
        if((await preferences.readDevice(live.workstationId,tx)).mode==="FIXED")throw new QueryDeliveryError("PIN_FIXED_QUERY_REQUIRED",403);
        if(queryId!==null&&!(await deps.listAccessibleQueries(live.userId,tx)).some(q=>q.id===queryId&&q.showInPortal!==false))throw new QueryDeliveryError("QUERY_DELIVERY_FORBIDDEN",403);
      };
      await check();
      const context=queryId===null?null:await openView(queryId,req);
      await preferences.savePersonal(actor.userId,queryId,async tx=>{await check(tx);if(context)await context.revalidate(tx);},executionMode);
      await check();
      res.json({status:"OK",personalQueryId:queryId,personalExecutionMode:executionMode});
    }catch(error){next(error);}
  });
  router.put("/refresh",async(req,res,next)=>{
    try{
      const parsed=z.object({seconds:refreshSecondsSchema.nullable()}).strict().safeParse(req.body);
      if(!parsed.success){res.status(400).json({error:{code:"VALIDATION_ERROR"}});return;}
      if(!preferences){res.status(503).json({error:{code:"PIN_DEFAULTS_SCHEMA_REQUIRED"}});return;}
      const actor=await readActor(req);
      const check=async(tx?:sql.Transaction)=>{
        const live=await readActor(req,tx);
        if(live.sessionId!==actor.sessionId||live.workstationId!==actor.workstationId||live.userId!==actor.userId||live.generation!==actor.generation||live.tokenVersion!==actor.tokenVersion||live.pinVersion!==actor.pinVersion||live.credentialVersion!==actor.credentialVersion)throw new QueryDeliveryError("PIN_SESSION_INVALID",401);
      };
      const refresh=await preferences.saveRefresh(actor.workstationId,actor.userId,parsed.data.seconds,check);
      await check();res.json({refresh});
    }catch(error){next(error);}
  });
  router.put("/fullscreen",async(req,res,next)=>{
    try{
      const parsed=z.object({enabled:fullscreenValueSchema.nullable()}).strict().safeParse(req.body);
      if(!parsed.success){res.status(400).json({error:{code:"VALIDATION_ERROR"}});return;}
      if(!preferences){res.status(503).json({error:{code:"PIN_DEFAULTS_SCHEMA_REQUIRED"}});return;}
      const actor=await readActor(req);
      const check=async(tx?:sql.Transaction)=>{
        const live=await readActor(req,tx);
        if(live.sessionId!==actor.sessionId||live.workstationId!==actor.workstationId||live.userId!==actor.userId||live.generation!==actor.generation||live.tokenVersion!==actor.tokenVersion||live.pinVersion!==actor.pinVersion||live.credentialVersion!==actor.credentialVersion)throw new QueryDeliveryError("PIN_SESSION_INVALID",401);
      };
      const fullscreen=await preferences.saveFullscreen(actor.workstationId,actor.userId,parsed.data.enabled,check);
      await check();res.json({fullscreen});
    }catch(error){next(error);}
  });
  // Reuse the existing runtime's metadata, fixed options, QueryDelivery engine,
  // serialization and final Audit coordinator. PIN cannot reach favorites,
  // exports, Dataset management, drill-down contexts or any JWT-only endpoint.
  router.use((req, res, next) => {
    if (!((req.method === "GET" && /^\/\d+(?:\/parameters\/[A-Z][A-Z0-9_]*\/options)?\/?$/.test(req.path))
      || (req.method === "POST" && /^\/\d+\/execute\/?$/.test(req.path))
      || (req.method === "GET" && /^\/\d+\/hierarchy\/capabilities\/?$/.test(req.path))
      || (req.method === "POST" && /^\/\d+\/hierarchy\/contexts(?:\/[A-Za-z0-9_-]{43}\/(?:page|navigate|back|refresh|master))?\/?$/.test(req.path))
      || (req.method === "DELETE" && /^\/\d+\/hierarchy\/contexts\/[A-Za-z0-9_-]{43}\/?$/.test(req.path)))) {
      res.status(403).json({ error: { code: "PIN_ASSURANCE_REQUIRED" } }); return;
    }
    next();
  });
  router.use(createQueryHierarchyRouter(hierarchyDeps,identity));
  router.use(createQueryRuntimeRouter({ ...deps, delivery,
    authenticate: async (req, res, next) => {
      try {
        const actor = await identity(req);
        req.authUser = { id: actor.userId, username: "", displayName: "", permissions: actor.permissions };
        next();
      } catch (error) { next(error); }
    },
  }, identity, managerDelivery));
  return router;
}
