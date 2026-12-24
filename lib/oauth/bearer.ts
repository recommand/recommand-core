import { recordGrantUse } from "@core/data/oauth-grants";
import { isOAuthAccessToken, verifyAccessToken } from "@core/data/oauth-tokens";
import { users } from "@core/db/schema";
import { apiResource, protectedResourceMetadataUrl, requestResource } from "@core/lib/oauth/resource";
import { db } from "@recommand/db";
import { eq } from "drizzle-orm";
import type { PermissionGrant } from "@core/lib/permissions";
import type { Context } from "hono";
import type { Session } from "../session";

/** The grant behind a request's OAuth access token, for checks that read `c.var.grant`. */
export type RequestGrant = {
  // Null for a token from the JWT bearer flow
  clientId: string | null;
  globalPermissionIds: string[];
  id: string;
  /** Per team, the permissions the grant holds there, each with the resources it reaches. */
  permissionGrantsByTeam: Map<string, PermissionGrant[]>;
};

const bearerToken = (c: Context): string | null => {
  const [scheme, token] = c.req.header("Authorization")?.split(" ") ?? [];

  // The scheme is case-insensitive (RFC 9110, section 11.1)
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
};

/** Whether the request presents one of this server's access tokens, valid or not. */
export const presentsOAuthAccessToken = (c: Context) => {
  const token = bearerToken(c);

  return token !== null && isOAuthAccessToken(token);
};

/**
 * Whether the request presents a bearer token of any kind, valid or not. One that
 * doesn't authenticate the request is invalid to its client, whether it expired,
 * is malformed or isn't one of this server's (RFC 6750, section 3.1).
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/WWW-Authenticate
 * @see https://www.rfc-editor.org/rfc/rfc6750#section-3.1
 */
export const presentsBearerToken = (c: Context) => bearerToken(c) !== null;

/**
 * Verifies an OAuth access token (RFC 6750) as one more way to authenticate. It
 * never carries admin access, and isn't bound to one team: the grant says which
 * teams it reaches.
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Authorization
 * @see https://www.rfc-editor.org/rfc/rfc6750#section-2.1
 */
export const verifyOAuthAccessToken = async (c: Context): Promise<Session | null> => {
  const token = bearerToken(c);
  const verified = token ? await verifyAccessToken(token) : null;
  if (!verified?.grant.userId) {
    return null;
  }

  // A token meant for another resource, such as the MCP server's for the API, isn't
  // for this one (RFC 8707, section 2). One issued without a resource is meant for
  // the API, as its audience says: MCP clients have to name the MCP server.
  // https://www.rfc-editor.org/rfc/rfc8707#section-2
  const resources = verified.resources.length > 0 ? verified.resources : [apiResource()];
  if (!resources.includes(requestResource(c))) {
    return null;
  }

  const [user] = await db
    .select({ language: users.language })
    .from(users)
    .where(eq(users.id, verified.grant.userId))
    .limit(1);
  if (!user) {
    return null;
  }

  await recordGrantUse(verified.grant);

  return {
    apiKey: null,
    grant: {
      clientId: verified.grant.clientId,
      globalPermissionIds: verified.globalPermissionIds,
      id: verified.grant.id,
      permissionGrantsByTeam: verified.permissionGrantsByTeam,
    },
    isAdmin: false,
    language: user.language ?? "en",
    teamId: null,
    userId: verified.grant.userId,
  };
};

/**
 * Tells an OAuth client what to do next (RFC 6750, section 3): which permission
 * to ask the user for, or that its token is no longer valid, and where to find
 * the metadata of the resource it called (RFC 9728, section 5.1).
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/WWW-Authenticate
 * @see https://www.rfc-editor.org/rfc/rfc6750#section-3
 * @see https://www.rfc-editor.org/rfc/rfc9728#section-5.1
 */
export const setBearerChallenge = (
  c: Context,
  challenge: { error?: "insufficient_scope" | "invalid_token"; scope?: string } = {}
) => {
  const parameters = [
    `resource_metadata="${protectedResourceMetadataUrl(requestResource(c))}"`,
    challenge.error ? `error="${challenge.error}"` : null,
    // Only a missing permission names what to ask for
    challenge.scope ? `scope="${challenge.scope}"` : null,
  ].filter(Boolean);
  c.header("WWW-Authenticate", `Bearer ${parameters.join(", ")}`);
};
