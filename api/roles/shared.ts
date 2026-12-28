import { describeErrorResponse, insufficientPermissionBody } from "@core/lib/api-docs";
import { z } from "zod";
import "zod-openapi/extend";

export const roleName = z.string().trim().min(1).max(60);
export const roleDescription = z.string().trim().max(200);

export const roleSchema = z
  .object({
    createdAt: z.string().datetime(),
    description: z.string().openapi({ description: "What the role is for. Empty when it has none." }),
    id: z.string().openapi({ description: "The role's id." }),
    memberIds: z.array(z.string()).openapi({ description: "The ids of the users who hold the role, invited ones included." }),
    name: z.string().openapi({ description: "The role's name, unique within the team whatever its case." }),
    permissionIds: z.array(z.string()).openapi({ description: "The ids of the team permissions the role holds." }),
    teamId: z.string(),
    updatedAt: z.string().datetime(),
  })
  .openapi({ description: "A named set of team permissions. A member who holds it can do what it allows.", ref: "TeamRole" });

export const memberRoleIdsSchema = z.object({
  roleIds: z.array(z.string()).openapi({ description: "The ids of the roles the member holds." }),
});

export const teamParamSchema = z.object({ teamId: z.string() });

export const roleParamSchema = z.object({ roleId: z.string(), teamId: z.string() });

export const memberParamSchema = z.object({ teamId: z.string(), userId: z.string() });

export const ROLE_TAGS = ["Roles"];

export const roleNotFoundResponse = describeErrorResponse(404, "The team has no role with that id");

// Replaces the 403 `requirePermission` documents, so it names that cause too
export const lacksPermissionResponse = describeErrorResponse(
  403,
  "The credential lacks the `core.team.manage` permission, or a permission the change gives or takes.",
  insufficientPermissionBody
);

export const invalidRoleResponse = describeErrorResponse(
  400,
  "The request doesn't match its schema, or a permission is unknown, not a team permission, or one that can't be part of a role.",
  z.object({
    code: z.literal("individual_only_permission").optional().openapi({
      description: "Set when a permission is given to one member at a time and can't be part of a role.",
    }),
  }).openapi({ ref: "InvalidTeamRoleErrorResponse" })
);

export const roleNameTakenResponse = describeErrorResponse(
  409,
  "The team already has a role with that name",
  z.object({ code: z.literal("role_name_taken").optional() }).openapi({ ref: "TeamRoleNameTakenErrorResponse" })
);
