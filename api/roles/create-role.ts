import { createTeamRole } from "@core/data/roles";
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
import { assertKeyHolds } from "./key-permissions";
import { invalidRoleResponse, lacksPermissionResponse, ROLE_TAGS, roleDescription, roleName, roleNameTakenResponse, roleSchema, teamParamSchema } from "./shared";

const server = new Server();

const _createRole = server.post(
  "/auth/teams/:teamId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "Make a role in the team. Putting a permission in a role is giving it, so the caller must be able to grant each of them, and an API key must hold them itself.",
    hide: true,
    operationId: "createTeamRole",
    responses: {
      ...describeSuccessResponse("The role was made", z.object({ role: roleSchema })),
      ...invalidRoleResponse,
      ...lacksPermissionResponse,
      ...roleNameTakenResponse,
      ...describeErrorResponse(500, "Failed to make the role"),
    },
    summary: "Create Team Role",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", teamParamSchema),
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

export type CreateRole = typeof _createRole;

export default server;
