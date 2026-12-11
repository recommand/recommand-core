import type { ActorPrincipal } from "@core/data/principal-permissions";
import { hasPrincipalGlobalPermission } from "@core/data/principal-permissions";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import type { Context } from "hono";

/**
 * Whether the request's user, or the API key it authenticated with, holds the global permission.
 * An OAuth grant never does: no client can be granted a global permission.
 */
export const hasRequestGlobalPermission = async <E extends AuthenticatedUserContext>(c: Context<E>, permissionId: string) => {
  const apiKey = c.get("apiKey");
  const user = c.var.user;
  if (!user || c.get("grant")) {
    return false;
  }

  const principal: ActorPrincipal = apiKey
    ? { apiKeyId: apiKey.id, ownerIsAdmin: user.isAdmin, ownerUserId: user.id, teamId: apiKey.teamId, type: "api_key" }
    : { type: "user", userId: user.id };

  return hasPrincipalGlobalPermission(principal, permissionId);
};
