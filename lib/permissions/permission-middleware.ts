import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { DescribeRouteOptions } from "hono-openapi";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import type { AuthenticatedUserContext } from "../auth-middleware";
import { describeMiddleware, listReachableTeamIds, refuseOAuthToken, unauthorizedResponse } from "../auth-middleware";
import { actionFailure } from "@recommand/lib/utils";
import type { ActorPrincipal } from "@core/data/principal-permissions";
import { getPrincipalResourceScope, listPrincipalTeamPermissionGrants } from "@core/data/principal-permissions";
import { getTeam } from "@core/data/teams";
import { describeErrorResponse, insufficientPermission, insufficientPermissionBody, outsideResourceScope } from "@core/lib/api-docs";
import { verifySession } from "../session";
import { audit } from "@core/lib/audit";
import { presentsBearerToken, setBearerChallenge } from "@core/lib/oauth/bearer";
import type { ResourceScope, ScopedResource } from "@core/lib/permissions";
import { credentialResourceScopes, getDelegablePermission, getRegisteredPermission, getResourceScopeType, resourceScopeCovers } from "@core/lib/permissions";
import { hasRequestGlobalPermission } from "@core/lib/permissions/request-global-permission";

/**
 * Who a request acts as in a team, for a permission check: its OAuth grant, its
 * API key, or else its user.
 */
export const requestPrincipal = (c: Context, user: { id: string; isAdmin: boolean }, teamId: string): ActorPrincipal => {
  const apiKey = c.get("apiKey");
  const grant = c.get("grant");

  return grant
    ? { grantId: grant.id, permissionGrants: grant.permissionGrantsByTeam.get(teamId) ?? [], type: "oauth_grant" as const, userId: user.id }
    : apiKey
      ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" as const }
      : { type: "user" as const, userId: user.id };
};

/**
 * The resources the request's user, or the API key or OAuth grant it authenticated with, reaches
 * with the team permission in its team, or `null` when it doesn't hold the permission there.
 */
export const getRequestResourceScope = async <E extends AuthenticatedUserContext>(
  c: Context<E>,
  permissionId: string
): Promise<ResourceScope | null> => {
  const user = c.var.user;
  const teamId = c.get("team")?.id;
  if (!user || !teamId) {
    return null;
  }

  return getPrincipalResourceScope(requestPrincipal(c, user, teamId), teamId, permissionId);
};

/**
 * Whether the request's user, or the API key or OAuth grant it authenticated with, holds the team
 * permission in its team for `resource`, or, without one, for the whole team.
 */
export const hasRequestPermission = async <E extends AuthenticatedUserContext>(
  c: Context<E>,
  permissionId: string,
  resource?: ScopedResource | null
) => resourceScopeCovers(await getRequestResourceScope(c, permissionId), resource);

/**
 * The teams the request's credential reaches, each with its name, the team permissions the credential holds there
 * and which of the team's resources it reaches with them, as the team routes check them, or `undefined` when the request authenticated with neither an API key nor an OAuth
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
        listPrincipalTeamPermissionGrants(requestPrincipal(c, user, teamId), teamId),
      ]);

      return {
        id: teamId,
        name: team.name,
        permissions: permissions.map(({ permissionId }) => permissionId).toSorted(),
        // Stated for each kind of resource, also where the credential isn't limited
        resourceScopes: credentialResourceScopes(permissions),
      };
    })
  );
};

/**
 * What a route does for a credential that holds its permission for some resources only.
 * Without `resource`, only a credential that holds the permission
 * for the whole team passes, so a route that was never taught about resource scopes can't leak past one.
 */
export type RequirePermissionOptions =
  | {
      /**
       * Lets the request pass whatever the credential reaches, for a route that narrows what it returns
       * or changes to `c.var.resourceScope` itself, as a list does.
       */
      resource?: "filtered";
    }
  | {
      /**
       * The route's own answer for a resource that doesn't exist. A credential gets it for a resource
       * out of its reach as well, so it can't tell a resource it may not see from one that isn't there.
       */
      notFound: (c: Context) => Promise<Response> | Response;
      /** How the operation's OpenAPI description documents `notFound`'s answer, such as its `404`. */
      notFoundResponse?: DescribeRouteOptions["responses"];
      /**
       * Names the resource the request acts on, and the request passes when the credential's resource
       * scope reaches it. `null` is for a resource that doesn't exist or that belongs to the whole team,
       * which no resource scope reaches. `undefined` is for a request that names no resource: it needs
       * the permission for the whole team, and is refused with `outside_resource_scope`.
       */
      resource: (c: Context) => Promise<ScopedResource | null | undefined> | ScopedResource | null | undefined;
    };

/**
 * Lets the request through when its user, or the API key or OAuth grant it authenticated with, holds the team permission
 * for what the request acts on, and sets `c.var.resourceScope` to the resources it reaches with it.
 * Of several permissions, any one will do. List the narrowest first: an OAuth client that holds none is told to ask
 * for the first one it can be granted.
 * The operation's OpenAPI description gains the 403, which names the permission, and `notFoundResponse`, and lists the permission on
 * its `httpBasic` and `jwt` security requirements, and on `oauth2` when an app can be granted it. A route that sets
 * its own `security` must do so before this middleware, since a later description replaces it.
 */
export function requirePermission(permission: string | readonly [string, ...string[]], options: RequirePermissionOptions = {}) {
  const permissionIds = typeof permission === "string" ? ([permission] as const) : permission;
  // A denial is filed under the first permission, and says which others would have done
  const denied = {
    action: "authorize",
    subsystem: "core.permissions",
    outcome: "denied",
    objectType: "core.permission",
    objectId: permissionIds[0],
    ...(permissionIds.length > 1 ? { metadata: { anyOf: [...permissionIds] } } : {}),
  } as const;
  const middleware = createMiddleware<AuthenticatedUserContext>(async (c, next) => {
    const user = c.var.user;
    if (!user) {
      await audit(c, { ...denied, reasonCode: "unauthenticated" });
      return c.json(actionFailure("Unauthorized"), 401);
    }
    const teamId = c.get("team")?.id;
    if (!teamId) {
      await audit(c, { ...denied, reasonCode: "missing_team" });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    const held = (
      await Promise.all(permissionIds.map(async (id) => ({ id, resourceScope: await getRequestResourceScope(c, id) })))
    ).flatMap(({ id, resourceScope }) => (resourceScope ? [{ id, resourceScope }] : []));
    // One held for the whole team reaches the most
    const widest = held.find(({ resourceScope }) => resourceScope.access === "all") ?? held[0];
    if (!widest) {
      await audit(c, { ...denied, teamId, reasonCode: "missing_permission" });
      // An OAuth client can ask the user for the missing permission (RFC 6750, section 3.1).
      // No app can ever be granted a permission that isn't delegable, so `insufficient_scope`
      // would only send the client back to a consent that can't help.
      if (c.get("grant")) {
        // A challenge asks for every scope it lists, so of several permissions it names one.
        const scope = permissionIds.find((id) => getDelegablePermission(id));
        setBearerChallenge(c, scope ? { error: "insufficient_scope", scope } : {});
      }

      return c.json(insufficientPermission(...permissionIds), 403);
    }

    let { resourceScope } = widest;
    if (resourceScope.access === "selected" && options.resource !== "filtered") {
      const resource = "notFound" in options ? await options.resource(c) : undefined;
      const covering = held.find((permission) => resourceScopeCovers(permission.resourceScope, resource));
      if (!covering) {
        await audit(c, { ...denied, teamId, reasonCode: "outside_resource_scope" });

        // Only a request that names no resource is told why: for one that does, the refusal itself
        // would say the resource exists
        return "notFound" in options && resource !== undefined ? options.notFound(c) : c.json(outsideResourceScope(widest.id), 403);
      }
      resourceScope = covering.resourceScope;
    }

    c.set("resourceScope", resourceScope);

    await next();
  });
  const documentation = describeRoute({
    // A getter, as `security` below: whether a permission can be held for some resources only is
    // known once the package that registers it has
    get responses() {
      const names = permissionIds.flatMap((id) => {
        const resourceScopeType = getRegisteredPermission(id)?.resourceScopeType;

        return resourceScopeType ? [getResourceScopeType(resourceScopeType)?.name.toLowerCase() ?? "resources"] : [];
      });
      const resources = [...new Set(names)].join(" or ");
      const several = permissionIds.length > 1;
      const lacks = several
        ? `The credential holds none of the permissions that allow this operation (${permissionIds.map((id) => `\`${id}\``).join(", ")})`
        : `The credential lacks the \`${permissionIds[0]}\` permission`;
      const limited = resources ? `, holds ${several ? "one" : "it"} for some ${resources} only and this request needs more than those` : "";

      return {
        ...describeErrorResponse(403, `${lacks}${limited}, or the team can't use this operation.`, insufficientPermissionBody),
        ...("notFound" in options ? options.notFoundResponse : undefined),
      };
    },
    // OpenAPI 3.1 lets a requirement on any scheme list the roles it needs, so an API
    // key, Basic or JWT, documents the permission the route checks. A getter, since a
    // package can register its permissions after the routes that check them, so
    // whether an app can be granted one is only known once the document is generated
    get security(): Record<string, string[]>[] {
      return permissionIds.flatMap((id): Record<string, string[]>[] => [{ httpBasic: [id] }, { jwt: [id] }, ...(getDelegablePermission(id) ? [{ oauth2: [id] }] : [])]);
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

/** Lets the request through when its user, API key, or OAuth grant holds the global permission. */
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
    // Without a global permission, an app can only use this route by asking its user for this one
    if (grant && grant.globalPermissionIds.length === 0 && !getDelegablePermission(permissionId)) {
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
      // Tells an OAuth client which permission to ask for, when it can be granted it (RFC 6750, section 3.1)
      // https://www.rfc-editor.org/rfc/rfc6750#section-3.1
      if (grant) {
        setBearerChallenge(c, getDelegablePermission(permissionId) ? { error: "insufficient_scope", scope: permissionId } : {});
      }

      return c.json(insufficientPermission(permissionId), 403);
    }

    await next();
  });

  return describeMiddleware(middleware, { responses: unauthorizedResponse });
}
