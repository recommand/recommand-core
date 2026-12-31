import { zodValidator } from "@recommand/lib/zod-validator";
import { z } from "zod";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server } from "@recommand/lib/api";
import { requireAdmin, requireTeamAccess } from "@core/lib/auth-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import {
  grantGlobalPermission,
  grantPermission,
  getGrantablePermissions,
  getGrantableGlobalPermissions,
  getUserGlobalPermissions,
  getUserPermissionsForTeam,
  hasPermission,
  InvalidPermissionScopeError,
  LastTeamManagerError,
  listRoleNamesGiving,
  PermissionNotRegisteredError,
  NotAuthorizedError,
  revokeGlobalPermission,
  revokePermission,
} from "@core/data/permissions";
import { hasStoredPrincipalPermission } from "@core/data/principal-permissions";
import { lastTeamManagerFailure, lastTeamManagerResponse, requirePermission } from "@core/lib/permissions/permission-middleware";
import { audit } from "@core/lib/audit";
import { describeRoute } from "hono-openapi";

const server = new Server();

/** A request made with an API key only gives or takes the permissions the key holds itself. */
const keyLacksPermission = async (apiKey: { id: string } | null, permissionId: string) =>
  apiKey !== null && !(await hasStoredPrincipalPermission("api_key", apiKey.id, permissionId));

function serializePermissions(
  permissions: Awaited<ReturnType<typeof getGrantablePermissions>>,
) {
  return permissions.map((permission) => ({
    id: permission.id,
    name: permission.name,
    description: permission.description,
    resource: permission.resource,
    isIndividualOnly: permission.isIndividualOnly ?? false,
  }));
}

const _getPermissions = server.get(
  "/auth/teams/:teamId/permissions",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const teamId = c.get("team").id;
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      const grantablePermissions = await getGrantablePermissions(actorUserId, teamId);
      return c.json(actionSuccess({
        permissions: serializePermissions(grantablePermissions),
      }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _getUserPermissions = server.get(
  "/auth/teams/:teamId/members/:userId/permissions",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      userId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId } = c.req.valid("param");
      const teamId = c.get("team").id;

      const permissions = await getUserPermissionsForTeam(userId, teamId);
      return c.json(actionSuccess({ permissions }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _checkPermission = server.get(
  "/auth/teams/:teamId/members/:userId/permissions/:permissionId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      userId: z.string(),
      permissionId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId, permissionId } = c.req.valid("param");
      const teamId = c.get("team").id;

      const has = await hasPermission(userId, teamId, permissionId);
      return c.json(actionSuccess({ hasPermission: has }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _grantPermission = server.post(
  "/auth/teams/:teamId/members/:userId/permissions",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      userId: z.string(),
    })
  ),
  zodValidator(
    "json",
    z.object({
      permissionId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId } = c.req.valid("param");
      const { permissionId } = c.req.valid("json");
      const teamId = c.get("team").id;
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      if (await keyLacksPermission(c.get("apiKey"), permissionId)) {
        throw new NotAuthorizedError("API keys cannot grant permissions they do not have");
      }

      const permission = await grantPermission(userId, teamId, permissionId, actorUserId);
      await audit(c, {
        action: "grant_access",
        subsystem: "core.permissions",
        objectType: "core.permission",
        objectId: permissionId,
        after: {
          userId,
          teamId,
          permissionId,
        },
      });
      return c.json(actionSuccess({ permission }));
    } catch (error) {
      if (error instanceof PermissionNotRegisteredError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof InvalidPermissionScopeError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof NotAuthorizedError) {
        const { userId } = c.req.valid("param");
        const { permissionId } = c.req.valid("json");
        await audit(c, {
          action: "grant_access",
          subsystem: "core.permissions",
          outcome: "denied",
          objectType: "core.permission",
          objectId: permissionId,
          reasonCode: "not_authorized",
          metadata: { userId },
        });
        return c.json({ ...actionFailure(error.message), code: "insufficient_permission" as const }, 403);
      }
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _revokePermission = server.delete(
  "/auth/teams/:teamId/members/:userId/permissions/:permissionId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({ responses: lastTeamManagerResponse }),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      userId: z.string(),
      permissionId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId, permissionId } = c.req.valid("param");
      const teamId = c.get("team").id;
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      if (await keyLacksPermission(c.get("apiKey"), permissionId)) {
        throw new NotAuthorizedError("API keys cannot revoke permissions they do not have");
      }

      const wasRevoked = await revokePermission(userId, teamId, permissionId, actorUserId);
      if (!wasRevoked) {
        // Not granted directly, but the member can still have it. Saying it isn't found would hide that
        const roleNames = await listRoleNamesGiving(userId, teamId, permissionId);
        if (roleNames.length > 0) {
          return c.json(actionFailure(t`The member has this permission through a role: ${roleNames.join(", ")}. Change their roles to take it away.`), 404);
        }

        return c.json(actionFailure(t`Permission not found`), 404);
      }
      await audit(c, {
        action: "revoke_access",
        subsystem: "core.permissions",
        objectType: "core.permission",
        objectId: permissionId,
        before: {
          userId,
          teamId,
          permissionId,
        },
      });
      return c.json(actionSuccess());
    } catch (error) {
      if (error instanceof PermissionNotRegisteredError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof InvalidPermissionScopeError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof NotAuthorizedError) {
        const { userId, permissionId } = c.req.valid("param");
        await audit(c, {
          action: "revoke_access",
          subsystem: "core.permissions",
          outcome: "denied",
          objectType: "core.permission",
          objectId: permissionId,
          reasonCode: "not_authorized",
          metadata: { userId },
        });
        return c.json({ ...actionFailure(error.message), code: "insufficient_permission" as const }, 403);
      }
      if (error instanceof LastTeamManagerError) {
        const { userId, permissionId } = c.req.valid("param");
        await audit(c, {
          action: "revoke_access",
          subsystem: "core.permissions",
          outcome: "denied",
          objectType: "core.permission",
          objectId: permissionId,
          reasonCode: "last_team_manager",
          metadata: { userId },
        });
        return c.json(lastTeamManagerFailure(t`Give another active member the Manage team permission first, so someone can still manage this team.`), 409);
      }
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _getGlobalPermissions = server.get(
  "/auth/permissions/global",
  describeRoute({ hide: true }),
  requireAdmin(),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      const grantablePermissions = await getGrantableGlobalPermissions(actorUserId);
      return c.json(actionSuccess({
        permissions: serializePermissions(grantablePermissions),
      }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _getUserGlobalPermissions = server.get(
  "/auth/users/:userId/permissions/global",
  requireAdmin(),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      userId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId } = c.req.valid("param");
      const permissions = await getUserGlobalPermissions(userId);
      return c.json(actionSuccess({ permissions }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _grantGlobalPermission = server.post(
  "/auth/users/:userId/permissions/global",
  requireAdmin(),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      userId: z.string(),
    })
  ),
  zodValidator(
    "json",
    z.object({
      permissionId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId } = c.req.valid("param");
      const { permissionId } = c.req.valid("json");
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      const permission = await grantGlobalPermission(userId, permissionId, actorUserId);
      await audit(c, {
        action: "grant_access",
        subsystem: "core.permissions",
        objectType: "core.global_permission",
        objectId: permissionId,
        after: {
          userId,
          permissionId,
        },
      });
      return c.json(actionSuccess({ permission }));
    } catch (error) {
      if (error instanceof PermissionNotRegisteredError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof InvalidPermissionScopeError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof NotAuthorizedError) {
        const { userId } = c.req.valid("param");
        const { permissionId } = c.req.valid("json");
        await audit(c, {
          action: "grant_access",
          subsystem: "core.permissions",
          outcome: "denied",
          objectType: "core.global_permission",
          objectId: permissionId,
          reasonCode: "not_authorized",
          metadata: { userId },
        });
        return c.json(actionFailure(error.message), 403);
      }
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _revokeGlobalPermission = server.delete(
  "/auth/users/:userId/permissions/global/:permissionId",
  requireAdmin(),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      userId: z.string(),
      permissionId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { userId, permissionId } = c.req.valid("param");
      const actorUserId = c.var.user?.id;
      if (!actorUserId) {
        return c.json(actionFailure(t`User ID is required`), 400);
      }

      const wasRevoked = await revokeGlobalPermission(userId, permissionId, actorUserId);
      if (!wasRevoked) {
        return c.json(actionFailure(t`Permission not found`), 404);
      }
      await audit(c, {
        action: "revoke_access",
        subsystem: "core.permissions",
        objectType: "core.global_permission",
        objectId: permissionId,
        before: {
          userId,
          permissionId,
        },
      });
      return c.json(actionSuccess());
    } catch (error) {
      if (error instanceof PermissionNotRegisteredError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof InvalidPermissionScopeError) {
        return c.json(actionFailure(error.message), 400);
      }
      if (error instanceof NotAuthorizedError) {
        const { userId, permissionId } = c.req.valid("param");
        await audit(c, {
          action: "revoke_access",
          subsystem: "core.permissions",
          outcome: "denied",
          objectType: "core.global_permission",
          objectId: permissionId,
          reasonCode: "not_authorized",
          metadata: { userId },
        });
        return c.json(actionFailure(error.message), 403);
      }
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

export type Permissions =
  | typeof _getPermissions
  | typeof _getUserPermissions
  | typeof _checkPermission
  | typeof _grantPermission
  | typeof _revokePermission
  | typeof _getGlobalPermissions
  | typeof _getUserGlobalPermissions
  | typeof _grantGlobalPermission
  | typeof _revokeGlobalPermission;

export default server;
