import { listTeamRoles } from "@core/data/roles";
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
import { ROLE_TAGS, roleSchema, teamParamSchema } from "./shared";

const server = new Server();

const _listRoles = server.get(
  "/auth/teams/:teamId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "List the team's roles, oldest first, with the permissions each holds and the members who hold it.",
    hide: true,
    operationId: "listTeamRoles",
    responses: {
      ...describeSuccessResponse("The team's roles", z.object({ roles: z.array(roleSchema) })),
      ...describeErrorResponse(500, "Failed to list the roles"),
    },
    summary: "List Team Roles",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", teamParamSchema),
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

export type ListRoles = typeof _listRoles;

export default server;
