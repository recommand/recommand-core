import type { ActorPrincipal } from "@core/data/principal-permissions";
import { hasPrincipalGlobalPermission } from "@core/data/principal-permissions";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import type { Context } from "hono";

/**
 * Whether the request's user, the API key it authenticated with, or its OAuth grant holds the global permission.
 * Only a grant of a first-party client can hold one, and only the ones its client allows.
 */
export const hasRequestGlobalPermission = async <E extends AuthenticatedUserContext>(c: Context<E>, permissionId: string) => {
  const apiKey = c.get("apiKey");
  const grant = c.get("grant");
  const user = c.var.user;
  // A service or an installation only acts in a team
  if (!user || c.get("service") || c.get("installation")) {
    return false;
  }

  const principal: ActorPrincipal = grant
    ? { globalPermissionIds: grant.globalPermissionIds, grantId: grant.id, type: "oauth_grant", userId: user.id }
    : apiKey
      ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" }
      : { type: "user", userId: user.id };

  return hasPrincipalGlobalPermission(principal, permissionId);
};
