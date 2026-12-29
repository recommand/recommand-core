import { getTeamRole, updateTeamRole } from "@core/data/roles";
import { describeErrorResponse, describeSuccessResponse } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { roleSnapshot } from "./audit";
import { fail } from "./failure";
import { assertKeyHolds, symmetricDifference } from "./key-permissions";
import { invalidRoleResponse, lacksPermissionResponse, ROLE_TAGS, roleDescription, roleName, roleNameTakenResponse, roleNotFoundResponse, roleParamSchema, roleSchema } from "./shared";

const server = new Server();

const _updateRole = server.put(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "Change a role's name, description or permissions. Fields left out stay as they are, and `permissionIds` replaces the whole set. The change applies at once to every member who holds the role, and to their API keys and connected apps.",
    hide: true,
    operationId: "updateTeamRole",
    responses: {
      ...describeSuccessResponse("The role was changed", z.object({ role: roleSchema })),
      ...invalidRoleResponse,
      ...lacksPermissionResponse,
      ...roleNotFoundResponse,
      ...roleNameTakenResponse,
      ...describeErrorResponse(500, "Failed to change the role"),
    },
    summary: "Update Team Role",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", roleParamSchema),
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

export type UpdateRole = typeof _updateRole;

export default server;
