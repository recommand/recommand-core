import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import type { AuthenticatedUserContext } from "../auth-middleware";
import { describeMiddleware, listReachableTeamIds, refuseOAuthToken, unauthorizedResponse } from "../auth-middleware";
import { actionFailure } from "@recommand/lib/utils";
import type { ActorPrincipal } from "@core/data/principal-permissions";
import { hasPrincipalPermission, listPrincipalTeamPermissionIds } from "@core/data/principal-permissions";
import { getTeam } from "@core/data/teams";
import { describeErrorResponse, insufficientPermission, insufficientPermissionBody } from "@core/lib/api-docs";
import { verifySession } from "../session";
import { audit } from "@core/lib/audit";
import { presentsBearerToken, setBearerChallenge } from "@core/lib/oauth/bearer";
import { getDelegablePermission } from "@core/lib/permissions";
import { hasRequestGlobalPermission } from "@core/lib/permissions/request-global-permission";

/**
 * Who a request acts as in a team, for a permission check: its service, its
 * installation, its OAuth grant, its API key, or else its user.
 */
export const requestPrincipal = (c: Context, user: { id: string; isAdmin: boolean }, teamId: string): ActorPrincipal => {
  const service = c.get("service");
  if (service) {
    return { serviceId: service.id, type: "service" as const };
  }

  const installation = c.get("installation");
  if (installation) {
    return { installationId: installation.id, type: "installation" as const };
  }

  const apiKey = c.get("apiKey");
  const grant = c.get("grant");

  return grant
    ? { grantId: grant.id, permissionIds: grant.permissionIdsByTeam.get(teamId) ?? [], type: "oauth_grant" as const, userId: user.id }
    : apiKey
      ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" as const }
      : { type: "user" as const, userId: user.id };
};

/** Who a request acts as in its team, or null without a team or an authenticated actor. */
export const getActorPrincipal = <E extends AuthenticatedUserContext>(c: Context<E>): ActorPrincipal | null => {
  const user = c.var.user;
  const teamId = c.get("team")?.id;
  if (!teamId || (!c.get("service") && !c.get("installation") && !user?.id)) {
    return null;
  }

  return requestPrincipal(c, user, teamId);
};

/** Whether the request's user, or the credential it authenticated with, holds the team permission in its team. */
export const hasRequestPermission = async <E extends AuthenticatedUserContext>(c: Context<E>, permissionId: string) => {
  const user = c.var.user;
  const teamId = c.get("team")?.id;
  if (!user || !teamId) {
    return false;
  }

  return hasPrincipalPermission(requestPrincipal(c, user, teamId), teamId, permissionId);
};

/**
 * The teams the request's credential reaches, each with its name and the team permissions the credential holds there,
 * as the team routes check them, or `undefined` when the request authenticated with neither an API key nor an OAuth
 * access token: a signed-in user holds permissions per team, and such a request names no team. An API key lists
 * only its own team, an OAuth access token each team of its grant its user can still act in.
 */
export const listRequestTeams = async <E extends AuthenticatedUserContext>(c: Context<E>) => {
  const user = c.var.user;
  if ((!c.get("apiKey") && !c.get("grant")) || !user) {
    return undefined;
  }

  return Promise.all(
    (await listReachableTeamIds(c)).map(async (teamId) => {
      const [team, permissions] = await Promise.all([
        getTeam(teamId),
        listPrincipalTeamPermissionIds(requestPrincipal(c, user, teamId), teamId),
      ]);

      return { id: teamId, name: team.name, permissions: permissions.toSorted() };
    })
  );
};

/**
 * Lets the request through when its user, or the credential it authenticated with, holds the team permission.
 * The operation's OpenAPI description gains the 403, which names the permission, and lists the permission on
 * its `httpBasic` and `jwt` security requirements, and on `oauth2` when an app can be granted it. A route that sets
 * its own `security` must do so before this middleware, since a later description replaces it.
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
      // An OAuth client can ask the user for the missing permission (RFC 6750, section 3.1).
      // No app can ever be granted a permission that isn't delegable, so `insufficient_scope`
      // would only send the client back to a consent that can't help.
      if (c.get("grant")) {
        setBearerChallenge(c, getDelegablePermission(permissionId) ? { error: "insufficient_scope", scope: permissionId } : {});
      }

      return c.json(insufficientPermission(permissionId), 403);
    }

    await next();
  });
  const documentation = describeRoute({
    responses: describeErrorResponse(403, `The credential lacks the \`${permissionId}\` permission, or the team can't use this operation.`, insufficientPermissionBody),
    // OpenAPI 3.1 lets a requirement on any scheme list the roles it needs, so an API
    // key, Basic or JWT, documents the permission the route checks. A getter, since a
    // package can register its permissions after the routes that check them, so
    // whether an app can be granted one is only known once the document is generated
    get security(): Record<string, string[]>[] {
      return [{ httpBasic: [permissionId] }, { jwt: [permissionId] }, ...(getDelegablePermission(permissionId) ? [{ oauth2: [permissionId] }] : [])];
    },
  });

  // The description travels as a symbol property of describeRoute's middleware, which Object.assign copies
  return Object.assign(middleware, documentation);
}

const lastTeamManagerBody = z.object({
  code: z.literal("last_team_manager").openapi({
    description: "The member is the team's only active manager.",
  }),
});

/**
 * The `409` of a route that can take `core.team.manage` from a member. It is refused while the
 * member is the team's only member with a confirmed email who holds it, so the team keeps a manager.
 */
export const lastTeamManagerResponse = describeErrorResponse(
  409,
  "The member is the team's only member with a confirmed email who holds `core.team.manage`. Give it to another member first.",
  lastTeamManagerBody
);

/** The refusal of a change that would leave the team without an active manager. */
export const lastTeamManagerFailure = (message: string) => ({
  ...actionFailure(message),
  code: "last_team_manager" as const,
});

/** Lets the request through when its user, API key, or first-party OAuth grant holds the global permission. */
export function requireGlobalPermission(permissionId: string) {
  const middleware = createMiddleware<AuthenticatedUserContext>(async (c, next) => {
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
      setBearerChallenge(c, presentsBearerToken(c) ? { error: "invalid_token" } : {});
      return c.json(actionFailure("Unauthorized"), 401);
    }

    const grant = c.get("grant");
    // Only a first-party OAuth grant with global permissions can use a global route
    if (grant && grant.globalPermissionIds.length === 0) {
      return refuseOAuthToken(c);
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

    if (!(await hasRequestGlobalPermission(c, permissionId))) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.permissions",
        outcome: "denied",
        objectType: "core.global_permission",
        objectId: permissionId,
        reasonCode: "missing_permission",
      });

      return c.json(insufficientPermission(permissionId), 403);
    }

    await next();
  });

  return describeMiddleware(middleware, { responses: unauthorizedResponse });
}
