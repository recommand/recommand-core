import { zodValidator } from "@recommand/lib/zod-validator";
import { z } from "zod";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server, type Context } from "@recommand/lib/api";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import {
  InvalidPermissionScopeError,
  NotAuthorizedError,
  PermissionNotRegisteredError,
} from "@core/data/permissions";
import { hasStoredPrincipalPermission } from "@core/data/principal-permissions";
import {
  createTeamRole,
  deleteTeamRole,
  getTeamRole,
  getTeamRolesById,
  IndividualOnlyPermissionError,
  listMemberRoleIds,
  listTeamRoles,
  RoleInUseError,
  RoleNameTakenError,
  RoleNotFoundError,
  setMemberRoles,
  updateTeamRole,
  type TeamRole,
} from "@core/data/roles";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { audit } from "@core/lib/audit";

const server = new Server();

const roleName = z.string().trim().min(1).max(60);
const roleDescription = z.string().trim().max(200);

const roleSnapshot = (role: TeamRole) => ({
  description: role.description,
  name: role.name,
  permissionIds: [...role.permissionIds].sort(),
});

/** A request made with an API key only gives or takes the permissions the key holds itself. */
const assertKeyHolds = async (apiKey: { id: string } | null, permissionIds: string[]) => {
  if (apiKey === null) {
    return;
  }

  for (const permissionId of new Set(permissionIds)) {
    if (!(await hasStoredPrincipalPermission("api_key", apiKey.id, permissionId))) {
      throw new NotAuthorizedError("API keys cannot give or take permissions they do not have");
    }
  }
};

const symmetricDifference = (before: string[], after: string[]) => [
  ...before.filter((id) => !after.includes(id)),
  ...after.filter((id) => !before.includes(id)),
];

type Failure = {
  body: ReturnType<typeof actionFailure> & { code?: string; memberIds?: string[] };
  reasonCode: string;
  status: 400 | 403 | 404 | 409;
};

const describeFailure = (error: unknown, t: (strings: TemplateStringsArray, ...values: unknown[]) => string): Failure | null => {
  if (error instanceof RoleNotFoundError) {
    return { body: actionFailure(t`Role not found`), reasonCode: "role_not_found", status: 404 };
  }
  if (error instanceof RoleNameTakenError) {
    return { body: { ...actionFailure(t`This team already has a role with that name.`), code: "role_name_taken" as const }, reasonCode: "role_name_taken", status: 409 };
  }
  if (error instanceof RoleInUseError) {
    return {
      body: { ...actionFailure(t`Members still hold this role. Take it from them first.`), code: "role_in_use" as const, memberIds: error.memberIds },
      reasonCode: "role_in_use",
      status: 409,
    };
  }
  if (error instanceof IndividualOnlyPermissionError) {
    return {
      body: { ...actionFailure(t`This permission is given to one member at a time and can't be part of a role.`), code: "individual_only_permission" as const },
      reasonCode: "individual_only_permission",
      status: 400,
    };
  }
  if (error instanceof PermissionNotRegisteredError || error instanceof InvalidPermissionScopeError) {
    return { body: actionFailure(error.message), reasonCode: "invalid_permission", status: 400 };
  }
  if (error instanceof NotAuthorizedError) {
    return { body: { ...actionFailure(error.message), code: "insufficient_permission" as const }, reasonCode: "not_authorized", status: 403 };
  }

  return null;
};

const fail = async (
  c: Context,
  error: unknown,
  event: { action: string; objectId?: string; objectType: string; metadata?: Record<string, string> },
) => {
  const t = c.get("t");
  const failure = describeFailure(error, t);
  if (!failure) {
    console.error(error);

    return c.json(actionFailure(t`Internal server error`), 500);
  }
  if (failure.status !== 404) {
    await audit(c, { ...event, outcome: "denied", reasonCode: failure.reasonCode, subsystem: "core.roles" });
  }

  return c.json(failure.body, failure.status);
};

const _listRoles = server.get(
  "/auth/teams/:teamId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ teamId: z.string() })),
  async (c) => {
    const t = c.get("t");
    try {
      return c.json(actionSuccess({ roles: await listTeamRoles(c.get("team").id) }));
    } catch (error) {
      console.error(error);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _getRole = server.get(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ roleId: z.string(), teamId: z.string() })),
  async (c) => {
    const t = c.get("t");
    try {
      const role = await getTeamRole(c.get("team").id, c.req.valid("param").roleId);
      if (!role) {
        return c.json(actionFailure(t`Role not found`), 404);
      }

      return c.json(actionSuccess({ role }));
    } catch (error) {
      console.error(error);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _createRole = server.post(
  "/auth/teams/:teamId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ teamId: z.string() })),
  zodValidator(
    "json",
    z.object({
      description: roleDescription.optional(),
      name: roleName,
      permissionIds: z.array(z.string()).default([]),
    })
  ),
  async (c) => {
    try {
      const input = c.req.valid("json");
      const teamId = c.get("team").id;
      await assertKeyHolds(c.get("apiKey"), input.permissionIds);

      const role = await createTeamRole({ ...input, actorUserId: c.var.user.id, teamId });
      await audit(c, {
        action: "create",
        after: roleSnapshot(role),
        objectId: role.id,
        objectType: "core.role",
        subsystem: "core.roles",
      });

      return c.json(actionSuccess({ role }));
    } catch (error) {
      return fail(c, error, { action: "create", objectType: "core.role" });
    }
  }
);

const _updateRole = server.put(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ roleId: z.string(), teamId: z.string() })),
  zodValidator(
    "json",
    z.object({
      description: roleDescription.optional(),
      name: roleName.optional(),
      permissionIds: z.array(z.string()).optional(),
    })
  ),
  async (c) => {
    const { roleId } = c.req.valid("param");
    try {
      const input = c.req.valid("json");
      const teamId = c.get("team").id;
      if (input.permissionIds && c.get("apiKey") !== null) {
        const current = await getTeamRole(teamId, roleId);
        await assertKeyHolds(c.get("apiKey"), symmetricDifference(current?.permissionIds ?? [], input.permissionIds));
      }

      const { before, role } = await updateTeamRole({ ...input, actorUserId: c.var.user.id, roleId, teamId });
      await audit(c, {
        action: "update",
        after: roleSnapshot(role),
        before: roleSnapshot(before),
        metadata: { memberCount: role.memberIds.length },
        objectId: role.id,
        objectType: "core.role",
        subsystem: "core.roles",
      });

      return c.json(actionSuccess({ role }));
    } catch (error) {
      return fail(c, error, { action: "update", objectId: roleId, objectType: "core.role" });
    }
  }
);

const _deleteRole = server.delete(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ roleId: z.string(), teamId: z.string() })),
  async (c) => {
    const { roleId } = c.req.valid("param");
    try {
      const role = await deleteTeamRole({ actorUserId: c.var.user.id, roleId, teamId: c.get("team").id });
      await audit(c, {
        action: "delete",
        before: roleSnapshot(role),
        objectId: role.id,
        objectType: "core.role",
        subsystem: "core.roles",
      });

      return c.json(actionSuccess());
    } catch (error) {
      return fail(c, error, { action: "delete", objectId: roleId, objectType: "core.role" });
    }
  }
);

const _getMemberRoles = server.get(
  "/auth/teams/:teamId/members/:userId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ teamId: z.string(), userId: z.string() })),
  async (c) => {
    const t = c.get("t");
    try {
      const roleIds = (await listMemberRoleIds(c.get("team").id)).get(c.req.valid("param").userId) ?? [];

      return c.json(actionSuccess({ roleIds }));
    } catch (error) {
      console.error(error);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _setMemberRoles = server.put(
  "/auth/teams/:teamId/members/:userId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator("param", z.object({ teamId: z.string(), userId: z.string() })),
  zodValidator("json", z.object({ roleIds: z.array(z.string()) })),
  async (c) => {
    const { userId } = c.req.valid("param");
    try {
      const { roleIds } = c.req.valid("json");
      const teamId = c.get("team").id;
      const before = (await listMemberRoleIds(teamId)).get(userId) ?? [];
      if (c.get("apiKey") !== null) {
        const changed = await getTeamRolesById(teamId, symmetricDifference(before, roleIds));
        await assertKeyHolds(c.get("apiKey"), changed.flatMap((role) => role.permissionIds));
      }

      const result = await setMemberRoles({ actorUserId: c.var.user.id, roleIds, teamId, userId });
      if (result.addedRoleIds.length > 0 || result.removedRoleIds.length > 0) {
        await audit(c, {
          action: result.addedRoleIds.length > 0 ? "grant_access" : "revoke_access",
          after: { roleIds: result.roleIds, teamId, userId },
          before: { roleIds: before, teamId, userId },
          objectId: userId,
          objectType: "core.member_roles",
          subsystem: "core.roles",
        });
      }

      return c.json(actionSuccess({ roleIds: result.roleIds }));
    } catch (error) {
      return fail(c, error, { action: "grant_access", metadata: { userId }, objectId: userId, objectType: "core.member_roles" });
    }
  }
);

export type Roles =
  | typeof _listRoles
  | typeof _getRole
  | typeof _createRole
  | typeof _updateRole
  | typeof _deleteRole
  | typeof _getMemberRoles
  | typeof _setMemberRoles;

export default server;
