import { deleteTeamRole } from "@core/data/roles";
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
import { ROLE_TAGS, roleNotFoundResponse, roleParamSchema } from "./shared";

const server = new Server();

const _deleteRole = server.delete(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "Delete a role that no member holds.",
    hide: true,
    operationId: "deleteTeamRole",
    responses: {
      ...describeSuccessResponse("The role was deleted"),
      ...roleNotFoundResponse,
      ...describeErrorResponse(
        409,
        "Members still hold the role. Take it from them first.",
        z.object({
          code: z.literal("role_in_use").optional(),
          memberIds: z.array(z.string()).optional().openapi({ description: "The ids of the users who hold the role." }),
        }).openapi({ ref: "TeamRoleInUseErrorResponse" })
      ),
      ...describeErrorResponse(500, "Failed to delete the role"),
    },
    summary: "Delete Team Role",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", roleParamSchema),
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

export type DeleteRole = typeof _deleteRole;

export default server;
