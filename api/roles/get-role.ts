import { getTeamRole } from "@core/data/roles";
import { describeErrorResponse, describeSuccessResponse } from "@core/lib/api-docs";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { ROLE_TAGS, roleNotFoundResponse, roleParamSchema, roleSchema } from "./shared";

const server = new Server();

const _getRole = server.get(
  "/auth/teams/:teamId/roles/:roleId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "Get one of the team's roles.",
    hide: true,
    operationId: "getTeamRole",
    responses: {
      ...describeSuccessResponse("The role", z.object({ role: roleSchema })),
      ...roleNotFoundResponse,
      ...describeErrorResponse(500, "Failed to get the role"),
    },
    summary: "Get Team Role",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", roleParamSchema),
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

export type GetRole = typeof _getRole;

export default server;
