import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import type { AuthenticatedUserContext } from "../auth-middleware";
import { actionFailure } from "@recommand/lib/utils";
import { hasGlobalPermission } from "@core/data/permissions";
import { hasPrincipalPermission, listPrincipalTeamPermissionIds } from "@core/data/principal-permissions";
import { getTeam } from "@core/data/teams";
import { describeErrorResponse } from "@core/lib/api-docs";
import { verifySession } from "../session";
import { audit } from "@core/lib/audit";

// Optional, since an operation can refuse for other reasons too, such as a team
// without access to its documents, and those answers carry no `code`
export const insufficientPermissionBody = z.object({
  code: z.literal("insufficient_permission").optional().openapi({
    description:
      "Set when the credential lacks the permission the operation requires; the message names it. Other `403` responses of the operation come without it.",
  }),
});

/** Whether the request's user, or the API key it authenticated with, holds the team permission in its team. */
export const hasRequestPermission = async <E extends AuthenticatedUserContext>(c: Context<E>, permissionId: string) => {
  const user = c.var.user;
  const teamId = c.get("team")?.id;
  if (!user || !teamId) {
    return false;
  }

  const apiKey = c.get("apiKey");
  const principal = apiKey
    ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" as const }
    : { type: "user" as const, userId: user.id };

  return hasPrincipalPermission(principal, teamId, permissionId);
};

/**
 * The teams the request's credential reaches, each with its name and the permissions the credential holds there,
 * or `undefined` when the request didn't authenticate with an API key: a signed-in user holds permissions per team,
 * and such a request names no team. An API key lists only its own team.
 */
export const listRequestTeams = async <E extends AuthenticatedUserContext>(c: Context<E>) => {
  const apiKey = c.get("apiKey");
  const user = c.var.user;
  if (!apiKey || !user) {
    return undefined;
  }

  const [team, permissions] = await Promise.all([
    getTeam(apiKey.teamId),
    listPrincipalTeamPermissionIds({
      apiKeyId: apiKey.id,
      ownerIsAdmin: user.isAdmin,
      ownerUserId: user.id,
      teamId: apiKey.teamId,
      type: "api_key",
    }),
  ]);

  return [{ id: apiKey.teamId, name: team.name, permissions }];
};

/**
 * Lets the request through when its user, or the API key it authenticated with, holds the team permission.
 * The operation's OpenAPI description gains the 403, which names the permission, and lists the permission on
 * its `httpBasic` and `jwt` security requirements. A route that sets its own `security` must do so before this
 * middleware, since a later description replaces it.
 */
export function requirePermission(permissionId: string) {
  const middleware = createMiddleware<AuthenticatedUserContext>(async (c, next) => {
    const user = c.var.user;
    if (!user) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.permission",
        objectId: permissionId,
        reasonCode: "unauthenticated",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }
    const teamId = c.get("team")?.id;
    if (!teamId) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.permission",
        objectId: permissionId,
        reasonCode: "missing_team",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    if (!(await hasRequestPermission(c, permissionId))) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.permission",
        objectId: permissionId,
        teamId,
        reasonCode: "missing_permission",
      });

      return c.json(insufficientPermission(permissionId), 403);
    }

    await next();
  });
  const documentation = describeRoute({
    responses: describeErrorResponse(403, `The credential lacks the \`${permissionId}\` permission, or the team can't use this operation.`, insufficientPermissionBody),
    // OpenAPI 3.1 lets a requirement on any scheme list the roles it needs, so an API
    // key, Basic or JWT, documents the permission the route checks
    security: [{ httpBasic: [permissionId] }, { jwt: [permissionId] }],
  });

  // The description travels as a symbol property of describeRoute's middleware, which Object.assign copies
  return Object.assign(middleware, documentation);
}

/** The failure envelope for a credential that lacks a permission, with a code clients can act on. */
export const insufficientPermission = (permissionId: string) => ({
  ...actionFailure(`This operation needs the ${permissionId} permission.`),
  code: "insufficient_permission" as const,
});

export function requireGlobalPermission(permissionId: string) {
  return createMiddleware<AuthenticatedUserContext>(async (c, next) => {
    const session = await verifySession(c);
    if (!session?.userId) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.global_permission",
        objectId: permissionId,
        reasonCode: "unauthenticated",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    const user = c.var.user;
    if (!user) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.global_permission",
        objectId: permissionId,
        reasonCode: "unauthenticated",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    if (!(await hasGlobalPermission(user.id, permissionId))) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.global_permission",
        objectId: permissionId,
        reasonCode: "missing_permission",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    await next();
  });
}
