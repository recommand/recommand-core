import type { ActorPrincipal } from "@core/data/principal-permissions";
import { hasPrincipalGlobalPermission } from "@core/data/principal-permissions";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import type { Context } from "hono";

/**
 * Whether the request's user, the API key it authenticated with, or its OAuth grant holds the global permission.
 * A grant holds the ones its user gave the app, while its client may still be granted them.
 */
export const hasRequestGlobalPermission = async <E extends AuthenticatedUserContext>(c: Context<E>, permissionId: string) => {
  const apiKey = c.get("apiKey");
  const grant = c.get("grant");
  const user = c.var.user;
  if (!user) {
    return false;
  }

  const principal: ActorPrincipal = grant
    ? { globalPermissionIds: grant.globalPermissionIds, grantId: grant.id, type: "oauth_grant", userId: user.id }
    : apiKey
      ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" }
      : { type: "user", userId: user.id };

  return hasPrincipalGlobalPermission(principal, permissionId);
};
