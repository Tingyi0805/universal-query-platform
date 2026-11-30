import { strictIds } from "./workstationManagement.js";
import { createWorkstationManagementRouter } from "./workstationManagement.routes.js";
import bcrypt from "bcryptjs";
import { listDeviceCredentials, issueDeviceCredential, revokeDeviceCredential } from "./workstationCredential.repository.js";
import { listSharedWorkstations, createSharedWorkstation, updateSharedWorkstation, listWorkstationUsers, setWorkstationUsers } from "./sharedWorkstation.repository.js";
import { readQuickPinPolicy, updateQuickPinPolicy } from "./quickPinPolicy.repository.js";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { authenticateJwt, requirePermission } from "../auth/auth.middleware.js";
import { auditRequestContext } from "../audit/auditContext.js";
import { tryWriteAuditEvent } from "../audit/audit.repository.js";
import {
  countUsers,
  createInitialAdmin,
  createRole,
  createUser,
  deleteUser,
  getUserDeleteImpact,
  listPermissions,
  listRoles,
  listUsers,
  listUsersPaged,
  resetUserPassword,
  revokeUserSessions,
  updateRole,
  updateUser,
} from "./admin.repository.js";

const bootstrapSchema = z.object({
  bootstrapToken: z.string().min(1),
  username: z.string().trim().min(3).max(100),
  displayName: z.string().trim().min(1).max(200),
  password: z.string().min(10).max(200),
});

const roleCodesSchema = z.array(z.string().trim().min(1).max(100)).max(100).default([]);

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(100),
  displayName: z.string().trim().min(1).max(200),
  password: z.string().min(10).max(200),
  roleCodes: roleCodesSchema,
});

const updateUserSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  isActive: z.boolean(),
  roleCodes: roleCodesSchema,
});

const resetPasswordSchema = z.object({
  password: z.string().min(10).max(200),
});

const permissionCodesSchema = z.array(z.string().trim().min(1).max(100)).max(100).default([]);

const createRoleSchema = z.object({
  code: z.string().trim().min(3).max(100).regex(/^[A-Z0-9_]+$/),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).nullable().optional(),
  permissionCodes: permissionCodesSchema,
});

const updateRoleSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean(),
  permissionCodes: permissionCodesSchema,
});

const idSchema = z.coerce.number().int().positive();

export const adminRouter = Router();

adminRouter.get("/bootstrap/status", async (_req, res, next) => {
  try {
    const count = await countUsers();
    if (count === undefined) {
      res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
      return;
    }
    res.json({ bootstrapRequired: count === 0, bootstrapEnabled: Boolean(env.BOOTSTRAP_ADMIN_TOKEN) });
  } catch (error) { next(error); }
});

adminRouter.post("/bootstrap", async (req, res, next) => {
  try {
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "初始化資料格式不正確。" } });
      return;
    }
    if (!env.BOOTSTRAP_ADMIN_TOKEN || parsed.data.bootstrapToken !== env.BOOTSTRAP_ADMIN_TOKEN) {
      res.status(403).json({ error: { code: "INVALID_BOOTSTRAP_TOKEN", message: "初始化權杖不正確。" } });
      return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    await createInitialAdmin({ username: parsed.data.username, displayName: parsed.data.displayName, passwordHash });
    await tryWriteAuditEvent({
      eventType: "USER_BOOTSTRAP_ADMIN_CREATED",
      parameters: {
        username: parsed.data.username,
        displayName: parsed.data.displayName,
      },
      ...auditRequestContext(req),
    });
    res.status(201).json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "BOOTSTRAP_ALREADY_COMPLETED") {
      res.status(409).json({ error: { code: error.message, message: "系統管理員初始化已完成。" } });
      return;
    }
    next(error);
  }
});

adminRouter.use(authenticateJwt, requirePermission("MANAGE_USERS"));
adminRouter.use(createWorkstationManagementRouter());

adminRouter.get("/users", async (req, res, next) => {
  try {
    if (Object.keys(req.query).length === 0) {
      const users = await listUsers();
      if (!users) {
        res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
        return;
      }
      res.json({ users });
      return;
    }

    const parsed = z.object({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
      search: z.string().trim().max(200).optional(),
      status: z.enum(["ACTIVE","INACTIVE","ALL"]).default("ACTIVE"),
    }).safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者清單查詢條件不正確。" } });
      return;
    }

    const result = await listUsersPaged(parsed.data);
    if (!result) {
      res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
      return;
    }

    res.json({
      users: result.items,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / parsed.data.pageSize)),
    });
  } catch (error) { next(error); }
});

adminRouter.post("/users", async (req, res, next) => {
  try {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者資料格式不正確。" } });
      return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const id = await createUser({ ...parsed.data, passwordHash });
    await tryWriteAuditEvent({
      eventType: "USER_CREATED",
      userId: req.authUser?.id ?? null,
      parameters: {
        targetUserId: id,
        username: parsed.data.username,
        displayName: parsed.data.displayName,
        roleCodes: parsed.data.roleCodes,
      },
      ...auditRequestContext(req),
    });
    res.status(201).json({ id });
  } catch (error) {
    if ((error as { number?: number })?.number === 2627 || (error as { number?: number })?.number === 2601) {
      res.status(409).json({ error: { code: "USERNAME_EXISTS", message: "帳號已存在。" } });
      return;
    }
    next(error);
  }
});

adminRouter.put("/users/:id", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    const body = updateUserSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者資料格式不正確。" } });
      return;
    }
    await updateUser(id.data, body.data);
    await tryWriteAuditEvent({
      eventType: "USER_UPDATED",
      userId: req.authUser?.id ?? null,
      parameters: {
        targetUserId: id.data,
        displayName: body.data.displayName,
        isActive: body.data.isActive,
        roleCodes: body.data.roleCodes,
      },
      ...auditRequestContext(req),
    });
    res.json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "LAST_SYSTEM_ADMIN") {
      res.status(409).json({ error: { code: error.message, message: "不可停用或移除最後一位系統管理員的管理角色。" } });
      return;
    }
    if (error instanceof Error && error.message === "USER_NOT_FOUND") {
      res.status(404).json({ error: { code: error.message, message: "找不到使用者。" } });
      return;
    }
    next(error);
  }
});

adminRouter.get("/users/:id/delete-impact", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者 ID 不正確。" } });
      return;
    }
    res.json(await getUserDeleteImpact(id.data));
  } catch (error) {
    if (error instanceof Error && error.message === "USER_NOT_FOUND") {
      res.status(404).json({ error: { code: error.message, message: "找不到使用者。" } });
      return;
    }
    next(error);
  }
});

adminRouter.delete("/users/:id", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success || !req.authUser) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者 ID 不正確。" } });
      return;
    }

    if (id.data === req.authUser.id) {
      res.status(409).json({ error: { code: "CANNOT_DELETE_SELF", message: "不可刪除目前登入中的自己；如不再使用，請由另一位管理員停用此帳號。" } });
      return;
    }

    await deleteUser(id.data);
    await tryWriteAuditEvent({
      eventType: "USER_DELETED",
      userId: req.authUser.id,
      parameters: { targetUserId: id.data },
      ...auditRequestContext(req),
    });
    res.json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "LAST_SYSTEM_ADMIN") {
      res.status(409).json({ error: { code: error.message, message: "不可刪除最後一位系統管理員。" } });
      return;
    }
    if (error instanceof Error && error.message === "USER_HAS_HISTORY") {
      res.status(409).json({ error: { code: error.message, message: "此使用者已有稽核或發布歷史，為保留追溯紀錄不可永久刪除，請改為停用。" } });
      return;
    }
    if (error instanceof Error && error.message === "USER_NOT_FOUND") {
      res.status(404).json({ error: { code: error.message, message: "找不到使用者。" } });
      return;
    }
    if ((error as { number?: number })?.number === 547) {
      res.status(409).json({ error: { code: "USER_IN_USE", message: "此使用者仍被其他資料引用，請改為停用。" } });
      return;
    }
    next(error);
  }
});

adminRouter.post("/users/:id/reset-password", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    const body = resetPasswordSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "密碼格式不正確。" } });
      return;
    }
    await resetUserPassword(id.data, await bcrypt.hash(body.data.password, 12));
    await tryWriteAuditEvent({
      eventType: "USER_PASSWORD_RESET",
      userId: req.authUser?.id ?? null,
      parameters: { targetUserId: id.data },
      ...auditRequestContext(req),
    });
    res.json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "USER_NOT_FOUND_OR_NOT_LOCAL") {
      res.status(404).json({ error: { code: error.message, message: "找不到本機帳號，或此帳號不使用本機密碼。" } });
      return;
    }
    next(error);
  }
});

adminRouter.post("/users/:id/force-logout", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success || !req.authUser) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "使用者 ID 不正確。" } });
      return;
    }

    if (id.data === req.authUser.id) {
      res.status(409).json({
        error: {
          code: "CANNOT_FORCE_LOGOUT_SELF",
          message: "不可從此功能強制登出目前登入中的自己。",
        },
      });
      return;
    }

    const tokenVersion = await revokeUserSessions(id.data);
    await tryWriteAuditEvent({
      eventType: "USER_FORCED_LOGOUT",
      userId: req.authUser.id,
      parameters: {
        targetUserId: id.data,
        tokenVersion,
      },
      ...auditRequestContext(req),
    });

    res.json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "USER_NOT_FOUND") {
      res.status(404).json({ error: { code: error.message, message: "找不到使用者。" } });
      return;
    }
    next(error);
  }
});

adminRouter.get("/roles", async (_req, res, next) => {
  try {
    const roles = await listRoles();
    if (!roles) {
      res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
      return;
    }
    res.json({ roles });
  } catch (error) { next(error); }
});

adminRouter.get("/permissions", async (_req, res, next) => {
  try { res.json({ permissions: await listPermissions() }); } catch (error) { next(error); }
});

adminRouter.post("/roles", async (req, res, next) => {
  try {
    const parsed = createRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "角色資料格式不正確。" } });
      return;
    }
    const id = await createRole(parsed.data);
    await tryWriteAuditEvent({
      eventType: "ROLE_CREATED",
      userId: req.authUser?.id ?? null,
      parameters: {
        roleId: id,
        code: parsed.data.code,
        permissionCodes: parsed.data.permissionCodes,
      },
      ...auditRequestContext(req),
    });
    res.status(201).json({ id });
  } catch (error) {
    if ((error as { number?: number })?.number === 2627 || (error as { number?: number })?.number === 2601) {
      res.status(409).json({ error: { code: "ROLE_CODE_EXISTS", message: "角色代碼已存在。" } });
      return;
    }
    next(error);
  }
});

adminRouter.put("/roles/:id", async (req, res, next) => {
  try {
    const id = idSchema.safeParse(req.params.id);
    const body = updateRoleSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "角色資料格式不正確。" } });
      return;
    }
    await updateRole(id.data, body.data);
    await tryWriteAuditEvent({
      eventType: "ROLE_UPDATED",
      userId: req.authUser?.id ?? null,
      parameters: {
        roleId: id.data,
        name: body.data.name,
        isActive: body.data.isActive,
        permissionCodes: body.data.permissionCodes,
      },
      ...auditRequestContext(req),
    });
    res.json({ status: "OK" });
  } catch (error) {
    if (error instanceof Error && error.message === "SYSTEM_ROLE_PROTECTED") {
      res.status(409).json({ error: { code: error.message, message: "SYSTEM_ADMIN 角色不可停用。" } });
      return;
    }
    if (error instanceof Error && error.message === "ROLE_NOT_FOUND") {
      res.status(404).json({ error: { code: error.message, message: "找不到角色。" } });
      return;
    }
    next(error);
  }
});

import {getPinSessionPolicy,setPinSessionPolicy,pinSessionPolicySchema} from "../auth/workstationSessionPolicy.repository.js";
adminRouter.get("/pin-session-policy",async(_req,res,next)=>{try{res.setHeader("Cache-Control","no-store");res.json(await getPinSessionPolicy());}catch(e){next(e);}});
adminRouter.put("/pin-session-policy",async(req,res,next)=>{
 const parsed=z.object({policy:pinSessionPolicySchema,expected:pinSessionPolicySchema}).strict().safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:{code:"VALIDATION_ERROR",message:"閒置 1 至 15 分鐘；總有效期限 5 分鐘至 8 小時，且不得短於閒置期限。"}});return;}
 try{res.json(await setPinSessionPolicy(parsed.data.policy,parsed.data.expected,req.authUser!.id));}
 catch(e){const code=e instanceof Error?e.message:"";if(code==="PIN_SESSION_POLICY_ADMIN_REQUIRED"||code==="PIN_SESSION_POLICY_STALE"){res.status(code.endsWith("STALE")?409:403).json({error:{code,message:"設定未更新，請重新載入並確認管理者權限。"}});return;}next(e);}
});

adminRouter.get("/quick-pin-policy", async (_req, res, next) => {
  try {
    const policy = await readQuickPinPolicy();
    if (!policy) {
      res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
      return;
    }
    res.json(policy);
  } catch (error) { next(error); }
});

adminRouter.put("/quick-pin-policy", async (req, res, next) => {
  try {
    const parsed = z.object({ pinLength: z.number().int().min(4).max(12) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "PIN 長度必須為 4 至 12 位數。" } });
      return;
    }
    const updated = await updateQuickPinPolicy(parsed.data.pinLength);
    if (!updated) {
      res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED", message: "平台資料庫尚未設定。" } });
      return;
    }
    await tryWriteAuditEvent({
      eventType: "QUICK_PIN_POLICY_UPDATED", userId: req.authUser?.id ?? null,
      parameters: { pinLength: parsed.data.pinLength }, ...auditRequestContext(req),
    });
    res.json({ status: "OK", pinLength: parsed.data.pinLength, existingPinsMustBeReenrolled: true });
  } catch (error) { next(error); }
});

const workstationSchema = z.object({
  workstationCode: z.string().trim().min(2).max(100).regex(/^[A-Za-z0-9_-]+$/),
  displayName: z.string().trim().min(1).max(200),
  platformCode: z.enum(["WINDOWS", "ANDROID", "IOS", "UNKNOWN"]).default("UNKNOWN"),
});
adminRouter.get("/shared-workstations", async (_req, res, next) => {
  try {
    const items = await listSharedWorkstations();
    if (!items) { res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED" } }); return; }
    res.json({ workstations: items });
  } catch (error) { next(error); }
});
adminRouter.post("/shared-workstations", async (req, res, next) => {
  try {
    const parsed = workstationSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "工作站代碼或名稱格式錯誤。" } }); return; }
    const id = await createSharedWorkstation(parsed.data.workstationCode, parsed.data.displayName, parsed.data.platformCode);
    if (id === null) { res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED" } }); return; }
    await tryWriteAuditEvent({ eventType: "SHARED_WORKSTATION_CREATED", userId: req.authUser?.id ?? null,
      parameters: { workstationId: id, workstationCode: parsed.data.workstationCode }, ...auditRequestContext(req) });
    res.status(201).json({ id, pinLoginEnabled: false });
  } catch (error) {
    if ([2601, 2627].includes((error as { number?: number }).number ?? 0)) {
      res.status(409).json({ error: { code: "WORKSTATION_CODE_EXISTS", message: "工作站代碼已存在。" } }); return;
    }
    next(error);
  }
});
adminRouter.put("/shared-workstations/:id", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    const body = z.object({ displayName: z.string().trim().min(1).max(200), isActive: z.boolean() }).safeParse(req.body);
    if (!id.success || !body.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const status = await updateSharedWorkstation(id.data, body.data.displayName, body.data.isActive, req.authUser!.id);
    if (status !== "OK") {
      res.status(status === "NOT_CONFIGURED" ? 503 : 404).json({ error: { code: status } }); return;
    }
    await tryWriteAuditEvent({ eventType: "SHARED_WORKSTATION_UPDATED", userId: req.authUser?.id ?? null,
      parameters: { workstationId: id.data, isActive: body.data.isActive }, ...auditRequestContext(req) });
    res.json({ status: "OK", pinLoginEnabled: false });
  } catch (error) { next(error); }
});

adminRouter.get("/shared-workstations/:id/users", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const users = await listWorkstationUsers(id.data);
    if (!users) { res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED" } }); return; }
    res.json({ users });
  } catch (error) { next(error); }
});
adminRouter.put("/shared-workstations/:id/users", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    const body = z.object({ userIds: strictIds(100) }).strict().safeParse(req.body);
    if (!id.success || !body.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const status = await setWorkstationUsers(id.data, body.data.userIds);
    if (status !== "OK") {
      res.status(status === "NOT_CONFIGURED" ? 503 : status === "NOT_FOUND" ? 404 : 400)
        .json({ error: { code: status } }); return;
    }
    await tryWriteAuditEvent({ eventType: "SHARED_WORKSTATION_USERS_UPDATED", userId: req.authUser?.id ?? null,
      parameters: { workstationId: id.data, userIds: body.data.userIds }, ...auditRequestContext(req) });
    res.json({ status: "OK", pinLoginEnabled: false });
  } catch (error) { next(error); }
});

const credentialIdSchema = z.string().uuid();
adminRouter.get("/shared-workstations/:id/credentials", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const credentials = await listDeviceCredentials(id.data);
    if (!credentials) { res.status(503).json({ error: { code: "PLATFORM_DB_NOT_CONFIGURED" } }); return; }
    res.setHeader("Cache-Control", "no-store");
    res.json({ credentials });
  } catch (error) { next(error); }
});
adminRouter.post("/shared-workstations/:id/credentials", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const issued = await issueDeviceCredential(id.data);
    if (typeof issued === "string") {
      res.status(issued === "NOT_FOUND" ? 404 : 503).json({ error: { code: issued } }); return;
    }
    await tryWriteAuditEvent({ eventType: "WORKSTATION_CREDENTIAL_ISSUED", userId: req.authUser?.id ?? null,
      parameters: { workstationId: id.data, credentialId: issued.id }, ...auditRequestContext(req) });
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    res.status(201).json({ credentialId: issued.id, secret: issued.secret, warning: "ONE_TIME_SECRET_STORE_SECURELY" });
  } catch (error) { next(error); }
});
adminRouter.delete("/shared-workstations/:id/credentials/:credentialId", async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    const credentialId = credentialIdSchema.safeParse(req.params.credentialId);
    if (!id.success || !credentialId.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR" } }); return; }
    const status = await revokeDeviceCredential(id.data, credentialId.data);
    if (status !== "OK") {
      res.status(status === "NOT_FOUND" ? 404 : 503).json({ error: { code: status } }); return;
    }
    await tryWriteAuditEvent({ eventType: "WORKSTATION_CREDENTIAL_REVOKED", userId: req.authUser?.id ?? null,
      parameters: { workstationId: id.data, credentialId: credentialId.data }, ...auditRequestContext(req) });
    res.json({ status: "OK" });
  } catch (error) { next(error); }
});
