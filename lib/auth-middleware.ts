import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { DescribeRouteOptions } from "hono-openapi";
import { describeRoute } from "hono-openapi";
import { verifySession, type AuthenticationMethod, type SessionVerificationExtension } from "./session";
import { actionFailure } from "@recommand/lib/utils";
import { z } from "zod";
import "zod-openapi/extend";
import { getTeam, isMember, type Team } from "@core/data/teams";
import { lacksRequiredTwoFactor } from "@core/data/two-factor";
import { describeErrorResponse, insufficientPermission, insufficientPermissionBody, openEnum } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import type { RequestGrant } from "@core/lib/oauth/bearer";
import type { ResourceScope } from "@core/lib/permissions";
import { presentsBearerToken, setBearerChallenge } from "@core/lib/oauth/bearer";
import { hasRequestGlobalPermission } from "@core/lib/permissions/request-global-permission";

export type AuthenticatedUserContext = {
  Variables: {
    user: {
      id: string;
      isAdmin: boolean;
    };
    team: Team | null;
    teamId: string | null;
    apiKey: {
      id: string;
      // Issued for a team's signed assertion, so it says nothing about its user beyond that team
      isClientAssertion: boolean;
      teamId: string;
    } | null;
    authenticationMethod: AuthenticationMethod;
    // Set for an OAuth access token: the grant it was issued for
    grant: RequestGrant | null;
    // Set by `requirePermission`: the resources the credential reaches with the permission the route required
    resourceScope?: ResourceScope;
  };
};

export type AuthenticatedTeamContext = {
  Variables: {
    team: Team;
  };
};

/**
 * Gives `middleware` an OpenAPI description, which every route it guards gains. `describeRoute()`
 * returns a middleware that carries its description as a symbol property, which `Object.assign`
 * copies onto `middleware`. A middleware carries one description, so `spec` has to hold all of it.
 * The descriptions of a route's handlers are merged one response status at a time. A route that
 * describes a status the middleware describes too keeps both responses: their bodies become an
 * `anyOf` when they differ, and their descriptions are joined as paragraphs.
 */
export const describeMiddleware = <M extends object>(middleware: M, spec: DescribeRouteOptions): M =>
  Object.assign(middleware, describeRoute(spec));

/** The `401` an authentication middleware answers a request it can't authenticate with, for its description. */
export const unauthorizedResponse = describeErrorResponse(401, "Unauthorized");

export type AuthOptions = {
  /** An OAuth access token passes too: for a route that only answers about the credential itself, or reads the same for every team, so needs neither a team nor a permission. */
  allowOAuthToken?: boolean;
  /** The browser session of a user who still has to choose a password or passkey passes too: only for making that choice. */
  allowBeforeLoginChoice?: boolean;
  /** Only a signed-in browser session passes, not an API key: for what a user manages about their own account. */
  browserSessionOnly?: boolean;
  extensions?: SessionVerificationExtension[];
};

export type OptionalUserContext = {
  Variables: {
    // Not set without a session.
    user: { id: string; isAdmin: boolean } | undefined;
    authenticationMethod: AuthenticationMethod | undefined;
  };
};

/**
 * Reads the session when there is one, and lets the request through without
 * one: for public pages that show more to a signed-in user. With
 * `cookieOnly`, only a browser session counts; an API key never does.
 */
export function optionalAuth(options: AuthOptions & { cookieOnly?: boolean } = {}) {
  return createMiddleware<OptionalUserContext>(async (c, next) => {
    await verifySession(c, options.extensions, { allowedMethods: options.cookieOnly ? ["cookie"] : undefined });
    await next();
  });
}

export function requireAuth(options: AuthOptions = {}) {
  const middleware = createMiddleware<AuthenticatedUserContext>(async (c, next) => {
    // Verify user's session
    const session = await verifySession(c, options.extensions, { allowBeforeLoginChoice: options.allowBeforeLoginChoice });
    // Fetch user data
    if (!session?.userId) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.auth",
        outcome: "denied",
        objectType: "core.route",
        objectId: c.req.path,
        reasonCode: "unauthenticated",
      });
      // Tells a client where to find the API's metadata (RFC 9728, section 5.1), and one whose
      // bearer token didn't authenticate it that the token is invalid (RFC 6750, section 3)
      // https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/WWW-Authenticate
      // https://www.rfc-editor.org/rfc/rfc6750#section-3
      // https://www.rfc-editor.org/rfc/rfc9728#section-5.1
      setBearerChallenge(c, presentsBearerToken(c) ? { error: "invalid_token" } : {});

      return c.json(actionFailure("Unauthorized"), 401);
    }

    if (c.get("grant") && !options.allowOAuthToken) {
      return refuseOAuthToken(c);
    }

    if (options.browserSessionOnly && c.get("authenticationMethod") !== "cookie") {
      await audit(c, {
        action: "authorize",
        objectId: c.req.path,
        objectType: "core.route",
        outcome: "denied",
        reasonCode: "browser_session_required",
        subsystem: "core.auth",
      });

      return c.json(actionFailure("Only a signed-in browser session can use this endpoint"), 403);
    }

    // Successfully authenticated, continue to next middleware
    await next();
  });

  return describeMiddleware(middleware, { responses: unauthorizedResponse });
}

/**
 * Lets an admin through: their browser session, or an API key of theirs that
 * holds `core.admin`. An OAuth access token never passes. Anyone else who is
 * signed in gets `403`, which the operation's OpenAPI description gains.
 */
export function requireAdmin(): MiddlewareHandler<AuthenticatedUserContext> {
  const middleware = createMiddleware<AuthenticatedUserContext>(async (c, next) => {
    // Verify user's session
    const session = await verifySession(c);
    if (!session?.userId) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.auth",
        outcome: "denied",
        objectType: "core.route",
        objectId: c.req.path,
        reasonCode: "unauthenticated",
      });
      return c.json(actionFailure("Unauthorized"), 401);
    }

    // An OAuth token never carries admin access
    if (c.get("grant")) {
      return refuseOAuthToken(c);
    }

    // Fetch user data
    const user: { id: string; isAdmin: boolean } | null = c.get("user");
    if (!user?.isAdmin) {
      await audit(c, {
        action: "authorize",
        subsystem: "core.auth",
        outcome: "denied",
        objectType: "core.route",
        objectId: c.req.path,
        reasonCode: "not_admin",
      });

      return c.json(insufficientPermission("core.admin"), 403);
    }

    // An admin's API key acts as an admin only when the key itself was given `core.admin`
    if (c.get("apiKey") && !(await hasRequestGlobalPermission(c, "core.admin"))) {
      await audit(c, {
        action: "authorize",
        objectId: "core.admin",
        objectType: "core.global_permission",
        outcome: "denied",
        reasonCode: "missing_permission",
        subsystem: "core.auth",
      });

      return c.json(insufficientPermission("core.admin"), 403);
    }

    // Successfully authenticated, continue to next middleware
    await next();
  });

  return describeMiddleware(middleware, {
    responses: {
      ...unauthorizedResponse,
      ...describeErrorResponse(
        403,
        "The user isn't an admin, their API key lacks the `core.admin` permission, or the request uses an OAuth access token.",
        insufficientPermissionBody
      ),
    },
  });
}

/**
 * Answers a request made with an OAuth access token on a route that isn't open
 * to OAuth clients, such as one that acts for the user rather than a team.
 */
export const refuseOAuthToken = async (c: Context) => {
  await audit(c, {
    action: "authorize",
    objectId: c.req.path,
    objectType: "core.route",
    outcome: "denied",
    reasonCode: "oauth_token_refused",
    subsystem: "core.auth",
  });

  return c.json(actionFailure("This endpoint can't be used with an OAuth access token"), 403);
};

export type TeamAccessOptions = {
  param?: string;
  getTeamId?: (c: Context) => string;
  /**
   * The team of what the request names, such as a company, for an OAuth grant
   * when the path has no team: a grant can cover several teams.
   */
  findTeamId?: (c: Context) => Promise<string | null>;
  extensions?: SessionVerificationExtension[];
  /**
   * Documents the `Recommand-Team` header, for a route whose path names neither a
   * team nor something of one: there, an OAuth grant that covers several teams has
   * to send it. Every route accepts the header either way.
   */
  documentTeamHeader?: boolean;
};

/**
 * The request header that names the team a request acts in, where its path names
 * neither a team nor something of one, such as a company. Without an `X-` prefix,
 * as RFC 6648 recommends.
 *
 * @see https://www.rfc-editor.org/rfc/rfc6648#section-3
 */
export const TEAM_HEADER = "Recommand-Team";

/** The team the `Recommand-Team` header names, if the request sends one. */
export const getTeamHeader = (c: Context): string | null => c.req.header(TEAM_HEADER)?.trim() || null;

/** Refuses a `Recommand-Team` header that names another team than the request does: it's never applied. */
export const refuseTeamMismatch = (c: Context) =>
  c.json({ ...actionFailure(`The ${TEAM_HEADER} header names another team than the request`), code: "team_mismatch" as const }, 400);

const teamHeaderErrorBody = z
  .object({
    code: openEnum(
      z.enum(["team_mismatch", "team_required"]).openapi({
        description:
          "`team_required` when an OAuth grant that covers several teams names no team; `team_mismatch` when the header names another team than the request does.",
        ref: "TeamSelectionErrorCode",
      }),
    ).optional(),
  })
  .openapi({ ref: "TeamSelectionErrorResponse" });

/**
 * Documents the `Recommand-Team` header, with the answers it can lead to. A route that documents
 * its own `400` or `404` keeps its description.
 */
const teamHeaderDescription = {
  parameters: [
    {
      description:
        "The team to act in. An OAuth grant that covers several teams has to name one, or gets `400` with `team_required`; a team the grant doesn't cover answers `404`. A credential bound to one team, such as an API key, may only name its own.",
      example: "team_01JQZ8X0M4T7RB6K9V2NDHW3PA",
      in: "header",
      name: TEAM_HEADER,
      required: false,
      schema: { type: "string" },
    },
  ],
  responses: {
    ...describeErrorResponse(400, "The request names no team, or names two different ones", teamHeaderErrorBody),
    ...describeErrorResponse(404, "The team the request names doesn't exist, or the credential can't act in it"),
  },
} satisfies DescribeRouteOptions;

/** Refuses a member without two-factor authentication in a team that requires it, with a code clients can act on. */
export const refuseMissingTwoFactor = (c: Context) =>
  c.json({ ...actionFailure("This team requires two-factor authentication. Set it up in your account first."), code: "two_factor_required" as const }, 403);

export type TeamAccessDenialReason = "not_in_grant" | "not_team_member" | "team_id_mismatch" | "two_factor_required" | "unauthenticated";

export type TeamAccess = { allowed: true } | { allowed: false; reason: TeamAccessDenialReason };

/**
 * Decides whether a verified session may act on a team. An OAuth access token
 * reaches the teams of its grant while its user is still a member, never through
 * admin access. A credential bound to a team (an API key or an integration
 * token) reaches only that team, any other session only the teams its user is a
 * member of. Admins reach every team.
 *
 * In a team that requires two-factor authentication, a user needs it to act there
 * themselves or through an app they connected, admins too. A team's own credentials,
 * such as its API keys, don't: nobody signs in with them.
 */
export const checkTeamAccess = async (c: Context, teamId: string): Promise<TeamAccess> => {
  const user: { id: string | null; isAdmin: boolean } | null = c.get("user");
  const grant: RequestGrant | null = c.get("grant") ?? null;
  if (grant) {
    if (!user?.id || !(await isMember(user.id, teamId))) {
      return { allowed: false, reason: "not_team_member" };
    }

    // A team is part of the grant when the grant holds a permission there
    if ((grant.permissionGrantsByTeam.get(teamId) ?? []).length === 0) {
      return { allowed: false, reason: "not_in_grant" };
    }

    // Without a client, the team's own key asked for the token, rather than a member who signed in
    return grant.clientId && (await lacksRequiredTwoFactor(user.id, teamId))
      ? { allowed: false, reason: "two_factor_required" }
      : { allowed: true };
  }

  const credentialTeamId: string | null = c.get("teamId");
  if (credentialTeamId) {
    return user?.isAdmin || credentialTeamId === teamId ? { allowed: true } : { allowed: false, reason: "team_id_mismatch" };
  }

  if (!user?.id) {
    return { allowed: false, reason: "unauthenticated" };
  }

  if (!user.isAdmin && !(await isMember(user.id, teamId))) {
    return { allowed: false, reason: "not_team_member" };
  }

  return (await lacksRequiredTwoFactor(user.id, teamId)) ? { allowed: false, reason: "two_factor_required" } : { allowed: true };
};

/**
 * The teams of a credential bound to teams, each with whether it may act there, as
 * `checkTeamAccess` decides: the teams of an OAuth grant, or the team of an API key
 * or integration token. Empty for a session that reaches teams through its user's
 * memberships.
 */
export const listCredentialTeamAccess = async (c: Context): Promise<{ access: TeamAccess; teamId: string }[]> => {
  const grant: RequestGrant | null = c.get("grant") ?? null;
  if (grant) {
    return Promise.all([...grant.permissionGrantsByTeam.keys()].map(async (teamId) => ({ access: await checkTeamAccess(c, teamId), teamId })));
  }

  const credentialTeamId: string | null = c.get("teamId");

  return credentialTeamId ? [{ access: { allowed: true }, teamId: credentialTeamId }] : [];
};

/** The teams a credential bound to teams reaches, as `listCredentialTeamAccess` decides. */
export const listReachableTeamIds = async (c: Context): Promise<string[]> =>
  (await listCredentialTeamAccess(c)).filter(({ access }) => access.allowed).map(({ teamId }) => teamId);

const teamAccessForbiddenResponse = describeErrorResponse(
  403,
  "The team requires two-factor authentication, which the user hasn't set up, or the team isn't part of the OAuth access token's grant.",
  insufficientPermissionBody
);

export function requireTeamAccess(options: TeamAccessOptions = {}) {
  const middleware = createMiddleware<AuthenticatedUserContext & AuthenticatedTeamContext>(
    async (c, next) => {
      // Verify user's session
      const session = await verifySession(c, options.extensions);
      if(!session) {
        await audit(c, {
          action: "authorize",
          subsystem: "core.team_access",
          outcome: "denied",
          objectType: "core.route",
          objectId: c.req.path,
          reasonCode: "unauthenticated",
        });
        // Tells a client whose bearer token didn't authenticate it that the token is invalid
        setBearerChallenge(c, presentsBearerToken(c) ? { error: "invalid_token" } : {});

        return c.json(actionFailure("Unauthorized"), 401);
      }

      // Which team a request acts in can depend on `Recommand-Team`, so caches keep the answers apart
      c.header("Vary", TEAM_HEADER, { append: true });
      const teamIdFromRequest: string | undefined = options.getTeamId ? options.getTeamId(c) : c.req.param(options.param ?? "teamId");
      const credentialTeamId: string | null = c.get("teamId");
      const grant: RequestGrant | null = c.get("grant") ?? null;
      const grantTeamIds = grant ? [...grant.permissionGrantsByTeam.keys()] : [];
      const headerTeamId = getTeamHeader(c);
      const namedTeamId = teamIdFromRequest || (grant && !credentialTeamId ? await options.findTeamId?.(c) : null) || null;
      // A credential bound to a team doesn't reveal whether another team exists
      if (headerTeamId && credentialTeamId && headerTeamId !== credentialTeamId) {
        return c.json(actionFailure("Team not found"), 404);
      }

      // A team-bound credential addresses its own team unless the request names
      // one. A grant addresses the team of what the request names, the team the
      // header names, or its only team.
      const teamId =
        namedTeamId || headerTeamId || credentialTeamId || (grantTeamIds.length === 1 ? grantTeamIds[0] : null);
      if (!teamId) {
        if (grantTeamIds.length > 1) {
          return c.json(
            {
              ...actionFailure(`This OAuth grant covers several teams, so the request has to name one in the ${TEAM_HEADER} header`),
              code: "team_required" as const,
            },
            400
          );
        }

        return c.json(actionFailure("Team ID is required"), 400);
      }

      const access = await checkTeamAccess(c, teamId);
      if (!access.allowed) {
        await audit(c, {
          action: "authorize",
          subsystem: "core.team_access",
          outcome: "denied",
          objectType: "core.team",
          objectId: teamId,
          // A grant has no team of its own, and the team it asked for isn't one it reaches
          ...(access.reason !== "unauthenticated" && !grant ? { teamId: credentialTeamId ?? teamId } : {}),
          reasonCode: access.reason,
        });
        if (access.reason === "two_factor_required") {
          return refuseMissingTwoFactor(c);
        }

        // A team the header names outside the grant answers as one that doesn't exist
        if (grant && teamId === headerTeamId && !namedTeamId) {
          return c.json(actionFailure("Team not found"), 404);
        }

        // The user can grant the client a team they're a member of on the consent screen,
        // but not another team, so only the first asks for it
        if (grant) {
          setBearerChallenge(c, access.reason === "not_in_grant" ? { error: "insufficient_scope" } : {});

          return c.json(actionFailure("This team isn't part of the OAuth grant"), 403);
        }

        return c.json(
          actionFailure(
            access.reason === "team_id_mismatch"
              ? "Unauthorized: provided teamId does not match API key's teamId"
              : "Unauthorized"
          ),
          401
        );
      }

      // Only checked once the request may act in the team it names, so the answer
      // can't tell anyone else whether that team holds what the path names
      if (headerTeamId && namedTeamId && headerTeamId !== namedTeamId) {
        return refuseTeamMismatch(c);
      }

      const team = await getTeam(teamId);
      if (!team) {
        return c.json(actionFailure("Team not found"), 404);
      }
      c.set("team", team);

      await next();
    }
  );

  // A middleware carries one description, so the `401` and `403` join the `Recommand-Team` header's
  const responses = { ...unauthorizedResponse, ...teamAccessForbiddenResponse };

  return describeMiddleware(
    middleware,
    options.documentTeamHeader ? { ...teamHeaderDescription, responses: { ...teamHeaderDescription.responses, ...responses } } : { responses }
  );
}
