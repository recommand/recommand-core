import { listMemberRoleIds } from "@core/data/roles";
import { describeErrorResponse, describeSuccessResponse } from "@core/lib/api-docs";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import "zod-openapi/extend";
import { memberParamSchema, memberRoleIdsSchema, ROLE_TAGS } from "./shared";

const server = new Server();

const _getMemberRoles = server.get(
  "/auth/teams/:teamId/members/:userId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "List the roles a member holds in the team.",
    hide: true,
    operationId: "listTeamMemberRoles",
    responses: {
      ...describeSuccessResponse("The member's roles", memberRoleIdsSchema),
      ...describeErrorResponse(500, "Failed to list the member's roles"),
    },
    summary: "List Team Member Roles",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", memberParamSchema),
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

export type GetMemberRoles = typeof _getMemberRoles;

export default server;
