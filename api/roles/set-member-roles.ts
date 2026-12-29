import { getTeamRolesById, listMemberRoleIds, setMemberRoles } from "@core/data/roles";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse, insufficientPermissionBody } from "@core/lib/api-docs";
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
import { fail } from "./failure";
import { assertKeyHolds, symmetricDifference } from "./key-permissions";
import { memberParamSchema, memberRoleIdsSchema, ROLE_TAGS } from "./shared";

const server = new Server();

const _setMemberRoles = server.put(
  "/auth/teams/:teamId/members/:userId/roles",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({
    description: "Replace the roles a member holds in the team. Giving or taking a role gives or takes every permission it holds, so the caller must be able to grant each of them, and an API key must hold them itself.",
    hide: true,
    operationId: "setTeamMemberRoles",
    responses: {
      ...describeSuccessResponse("The member's roles were replaced", memberRoleIdsSchema),
      ...describeValidationErrorResponse("The request doesn't match its schema"),
      // Replaces the 403 `requirePermission` documents, so it names these causes too
      ...describeErrorResponse(
        403,
        "The credential lacks the `core.team.manage` permission or a permission the change gives or takes, or the user is not a member of the team.",
        insufficientPermissionBody
      ),
      ...describeErrorResponse(404, "The team has no role with one of the ids"),
      ...describeErrorResponse(500, "Failed to replace the member's roles"),
    },
    summary: "Set Team Member Roles",
    tags: ROLE_TAGS,
  }),
  withTranslation(),
  zodValidator("param", memberParamSchema),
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

export type SetMemberRoles = typeof _setMemberRoles;

export default server;
