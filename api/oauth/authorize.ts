import { createAuthorizationCode } from "@core/data/oauth-authorization-codes";
import { findClient } from "@core/data/oauth-clients";
import { findInvalidConsentResourceScope } from "@core/data/oauth-grants";
import { listExplicitGlobalPermissionIds, listMemberTeamPermissionIds } from "@core/data/permissions";
import { getUserTeams } from "@core/data/teams";
import { hasTwoFactor, lacksRequiredTwoFactor } from "@core/data/two-factor";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse, permissionScopeSchema } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { requireAuth } from "@core/lib/auth-middleware";
import type { AuthorizationRequest } from "@core/lib/oauth/authorization-request";
import { buildRedirect, parseAuthorizationRequest } from "@core/lib/oauth/authorization-request";
import { isLoopbackRedirectUri } from "@core/lib/oauth/redirect-uri";
import { apiResource, mcpResource } from "@core/lib/oauth/resource";
import { permissionDelegationSchema } from "./responses";
import { getClientPermissionDelegation, getRegisteredPermission, getRegisteredResourceScopeTypes, getResourceScopeType } from "@core/lib/permissions";
import { rateLimit, withRateLimitHeaders } from "@core/lib/rate-limit";
import { withTranslation } from "@core/lib/translation-middleware";
import type { TranslationFunction } from "@core/lib/translations";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { describeRoute } from "hono-openapi";
import { z } from "zod";

const server = new Server();

const parametersSchema = z.object({
  client_id: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  redirect_uri: z.string().optional(),
  // A query has one value as a string, more as an array
  resource: z
    .union([z.string(), z.array(z.string())])
    .transform((resource) => [resource].flat())
    .optional(),
  response_type: z.string().optional(),
  scope: z.string().optional(),
  state: z.string().optional(),
});

const consentClientSchema = z
  .object({
    firstParty: z.boolean().openapi({ description: "Whether this is a first-party app." }),
    host: z.string().nullable().openapi({ description: "The host of the client's metadata document, which identifies it; null for a registered client." }),
    name: z.string().nullable(),
    uri: z.string().nullable().openapi({ description: "The client's home page, as its metadata gives it." }),
  })
  .openapi({ ref: "OAuthConsentClient" });

const consentPermissionSchema = z
  .object({
    delegation: permissionDelegationSchema,
    description: z.string().nullable(),
    id: z.string(),
    name: z.string(),
    resource: z.string().nullable(),
    resourceScopeType: z.string().nullable().openapi({
      description: "The id of the kind of resource the user can limit this permission to; null for one that always reaches the whole team.",
    }),
    scope: permissionScopeSchema,
  })
  .openapi({ ref: "OAuthConsentPermission" });

const consentResourceScopeTypeSchema = z
  .object({
    description: z.string().optional().openapi({ description: "What limiting the app to some of these resources does, for whoever chooses them." }),
    id: z.string().openapi({ description: "The id of the kind of resource." }),
    name: z.string().openapi({ description: "What the resources are called, in plural." }),
    notLimitedLabel: z.string().optional().openapi({
      description: "A few words that mark a permission a limit to some of these resources doesn't apply to.",
    }),
  })
  .openapi({ ref: "OAuthConsentResourceScopeType" });

const consentTeamSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    lacksTwoFactor: z.boolean().openapi({
      description: "Whether the team requires two-factor authentication and the user doesn't have it, so nothing can be granted there yet.",
    }),
    permissionIds: z.array(z.string()).openapi({ description: "The requested permissions the user holds in this team." }),
    resourceScopeTypes: z.array(consentResourceScopeTypeSchema).openapi({
      description: "The kinds of resource the user can limit the app to in this team.",
    }),
  })
  .openapi({ ref: "OAuthConsentTeam" });

const consentResourceSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .openapi({ ref: "OAuthConsentResource" });

const consentResourceScopeSchema = z
  .object({
    resourceIds: z.array(z.string().min(1)).min(1).max(1000).openapi({ description: "The resources the app can reach, at least one." }),
    resourceType: z.string().min(1).openapi({ description: "The kind of resource, as the team's `resourceScopeTypes` list it." }),
    teamId: z.string().min(1),
  })
  .openapi({ ref: "OAuthConsentResourceScope" });

const consentSchema = z
  .object({
    client: consentClientSchema,
    connectsTo: z.array(z.enum(["api", "mcp"])).openapi({ description: "What the app's tokens will be for: the API, the MCP server, or both." }),
    isLoopbackRedirect: z.boolean().openapi({ description: "Whether the user returns to a program on their own computer." }),
    permissions: z.array(consentPermissionSchema),
    redirectHost: z.string(),
    teams: z.array(consentTeamSchema),
  })
  .openapi({ ref: "OAuthConsent" });

// Each request can fetch a client's metadata document, and approving stores a
// code, so one user can't make the server do either without end
const authorizationLimits = [
  { key: (c: Context) => c.get("user").id, limit: 30, name: "oauth.authorize.user", windowMs: 10 * 60 * 1_000 },
];
const limitAuthorizations = () =>
  rateLimit(authorizationLimits, (c) => actionFailure({ request: [c.get("t")`Too many requests, try again later`] }));

// Asked once for each team the user limits, apart from the consent's own requests
const resourceLimits = [
  { key: (c: Context) => c.get("user").id, limit: 120, name: "oauth.authorize.resources.user", windowMs: 10 * 60 * 1_000 },
];

// Only someone signed in to the web app consents, not an API key; checked before
// the limit, so another credential doesn't use up the user's requests
const requireWebAppSignIn = createMiddleware<AuthenticatedUserContext & { Variables: { t: TranslationFunction } }>(async (c, next) =>
  c.get("authenticationMethod") === "cookie" ? next() : c.json(actionFailure({ login: [c.get("t")`Sign in again to continue`] }), 401)
);

// Per team the user is a member of, the requested team permissions they hold there
const listTeamChoices = async (userId: string, teamPermissionIds: string[]) => {
  if (teamPermissionIds.length === 0) {
    return [];
  }

  const teams = await getUserTeams(userId);
  const userHasTwoFactor = await hasTwoFactor(userId);

  return Promise.all(
    teams.map(async (team) => {
      // An app they connect can't do more in the team than they can themselves
      const lacksTwoFactor = team.requireTwoFactor && !userHasTwoFactor;
      const held = new Set(lacksTwoFactor ? [] : await listMemberTeamPermissionIds(userId, team.id));
      const permissionIds = teamPermissionIds.filter((permissionId) => held.has(permissionId));

      return {
        id: team.id,
        lacksTwoFactor,
        name: team.name,
        permissionIds,
        // What one of these permissions can be limited to, where the user can see the resources to pick from
        resourceScopeTypes: getRegisteredResourceScopeTypes()
          .filter(
            (type) =>
              held.has(type.readPermissionId) &&
              permissionIds.some((permissionId) => getRegisteredPermission(permissionId)?.resourceScopeType === type.id)
          )
          .map(({ description, id, name, notLimitedLabel }) => ({ description, id, name, notLimitedLabel }))
          .toSorted((a, b) => a.name.localeCompare(b.name)),
      };
    })
  );
};

const listGlobalChoices = async (userId: string, globalPermissionIds: string[]) => {
  if (globalPermissionIds.length === 0) {
    return [];
  }

  const held = new Set(await listExplicitGlobalPermissionIds(userId));

  return globalPermissionIds.filter((permissionId) => held.has(permissionId));
};

const splitRequestedPermissions = (request: AuthorizationRequest) => ({
  globalPermissionIds: request.permissionIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global"),
  teamPermissionIds: request.permissionIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "team"),
});

const redirectWithError = (result: { description: string; error: string; redirectUri: string; state: string | null }) =>
  buildRedirect(result.redirectUri, {
    error: result.error,
    error_description: result.description,
    iss: process.env.BASE_URL!,
    state: result.state,
  });

const _getAuthorization = server.get(
  "/oauth/authorize",
  requireAuth(),
  describeRoute({
    description: "Check an authorization request and return what the consent screen shows, or where to send the user back to with an error.",
    hide: true,
    operationId: "getOAuthConsent",
    // The sign-in check comes before the limit, so its `401` has no rate limit headers
    responses: {
      ...withRateLimitHeaders(authorizationLimits, {
        ...describeSuccessResponse("What the consent screen shows, or the redirect for an error", z.object({
          consent: consentSchema.nullable().openapi({ description: "Null when the request can only be answered with an error at `redirectTo`." }),
          redirectTo: z.string().nullable(),
        })),
        ...describeValidationErrorResponse("The request is invalid before its client and redirect URI can be trusted"),
      }),
      ...describeErrorResponse(401, "The user isn't signed in to the web app"),
      ...withRateLimitHeaders(authorizationLimits, describeErrorResponse(429, "The user made too many authorization requests")),
    },
    summary: "Get an OAuth Consent",
    tags: ["OAuth"],
  }),
  withTranslation(),
  requireWebAppSignIn,
  limitAuthorizations(),
  zodValidator("query", parametersSchema),
  async (c) => {
    const t = c.get("t");
    const result = await parseAuthorizationRequest(c.req.valid("query"), (clientId) => findClient(clientId));
    if (result.type === "invalid") {
      return c.json(actionFailure({ request: [result.description] }), 400);
    }

    if (result.type === "redirect") {
      return c.json(actionSuccess({ consent: null, redirectTo: redirectWithError(result) }));
    }

    const { request } = result;
    const requested = splitRequestedPermissions(request);
    const [teams, heldGlobalPermissionIds] = await Promise.all([
      listTeamChoices(c.get("user").id, requested.teamPermissionIds),
      listGlobalChoices(c.get("user").id, requested.globalPermissionIds),
    ]);
    const heldGlobal = new Set(heldGlobalPermissionIds);
    const visiblePermissionIds = request.permissionIds.filter(
      (permissionId) => getRegisteredPermission(permissionId)?.scope !== "global" || heldGlobal.has(permissionId)
    );

    return c.json(
      actionSuccess({
        consent: {
          client: {
            firstParty: request.client.kind === "first_party",
            host: URL.canParse(request.client.id) ? new URL(request.client.id).host : null,
            name: request.client.name,
            uri: request.client.clientUri,
          },
          // Without a `resource`, tokens are meant for the API
          connectsTo: [
            ...(request.resources.length === 0 || request.resources.includes(apiResource()) ? (["api"] as const) : []),
            ...(request.resources.includes(mcpResource()) ? (["mcp"] as const) : []),
          ],
          // Any program on the user's computer can listen on a local port and claim to be the client
          isLoopbackRedirect: isLoopbackRedirectUri(request.redirectUri),
          permissions: visiblePermissionIds.map((permissionId) => {
            const permission = getRegisteredPermission(permissionId)!;

            return {
              // `opt_in` permissions start unticked, so the user grants them deliberately
              delegation: getClientPermissionDelegation(permission, request.client),
              description: permission.description ?? null,
              id: permission.id,
              name: permission.name,
              resource: permission.resource ?? null,
              resourceScopeType: permission.resourceScopeType ?? null,
              scope: permission.scope ?? ("team" as const),
            };
          }),
          redirectHost: new URL(request.redirectUri).host,
          teams,
        },
        redirectTo: null,
      })
    );
  }
);

const _getAuthorizationResources = server.get(
  "/oauth/authorize/resources",
  requireAuth(),
  describeRoute({
    description: "List a team's resources of one kind, for the user to pick the ones an app can reach on the consent screen.",
    hide: true,
    operationId: "listOAuthConsentResources",
    // The sign-in check comes before the limit, so its `401` has no rate limit headers
    responses: {
      ...withRateLimitHeaders(resourceLimits, {
        ...describeSuccessResponse("The team's resources of this kind, sorted by name", z.object({ resources: z.array(consentResourceSchema) })),
        ...describeErrorResponse(403, "The user can't see these resources as a member of the team"),
      }),
      ...describeErrorResponse(401, "The user isn't signed in to the web app"),
      ...withRateLimitHeaders(resourceLimits, describeErrorResponse(429, "The user asked for too many lists of resources")),
    },
    summary: "List OAuth Consent Resources",
    tags: ["OAuth"],
  }),
  withTranslation(),
  requireWebAppSignIn,
  rateLimit(resourceLimits, (c) => actionFailure({ request: [c.get("t")`Too many requests, try again later`] })),
  zodValidator("query", z.object({ resourceType: z.string().min(1), teamId: z.string().min(1) })),
  async (c) => {
    const { resourceType, teamId } = c.req.valid("query");
    const userId = c.get("user").id;
    const type = getResourceScopeType(resourceType);
    // As a member, as the consent grants: an admin's consent carries no admin access
    if (
      !type ||
      !(await listMemberTeamPermissionIds(userId, teamId)).includes(type.readPermissionId) ||
      (await lacksRequiredTwoFactor(userId, teamId))
    ) {
      return c.json(actionFailure({ request: [c.get("t")`You can't see these in this team`] }), 403);
    }

    const resources = await type.listResources(teamId);

    return c.json(actionSuccess({ resources: resources.map(({ id, name }) => ({ id, name })).toSorted((a, b) => a.name.localeCompare(b.name)) }));
  }
);

const _decideAuthorization = server.post(
  "/oauth/authorize",
  requireAuth(),
  describeRoute({
    description: "Approve an authorization request with the teams and permissions the user chose, or deny it, and return where to send the user back to.",
    hide: true,
    operationId: "decideOAuthConsent",
    // The sign-in check comes before the limit, so its `401` has no rate limit headers
    responses: {
      ...withRateLimitHeaders(authorizationLimits, {
        ...describeSuccessResponse("Where to send the user back to, with a code or an error", z.object({ redirectTo: z.string() })),
        ...describeValidationErrorResponse("The request is invalid, or the choice grants nothing"),
      }),
      ...describeErrorResponse(401, "The user isn't signed in to the web app"),
      ...withRateLimitHeaders(authorizationLimits, describeErrorResponse(429, "The user made too many authorization requests")),
    },
    summary: "Decide on an OAuth Consent",
    tags: ["OAuth"],
  }),
  withTranslation(),
  requireWebAppSignIn,
  limitAuthorizations(),
  zodValidator(
    "json",
    z.object({
      parameters: parametersSchema,
      // The permissions the user chose, from those the teams offer; absent when the user denies the request
      permissionIds: z.array(z.string()).optional(),
      // Per team and kind of resource, the ones the user limited the app to; whatever isn't listed is granted for the whole team
      resourceScopes: z.array(consentResourceScopeSchema).max(100).optional(),
      // The teams the user picked; null when the user denies the request
      teamIds: z.array(z.string().min(1)).nullable(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    const { parameters, permissionIds: chosen, resourceScopes = [], teamIds } = c.req.valid("json");
    const result = await parseAuthorizationRequest(parameters, (clientId) => findClient(clientId));
    if (result.type === "invalid") {
      return c.json(actionFailure({ request: [result.description] }), 400);
    }

    if (result.type === "redirect") {
      return c.json(actionSuccess({ redirectTo: redirectWithError(result) }));
    }

    const { request } = result;
    const userId = c.get("user").id;
    if (teamIds === null) {
      await audit(c, {
        action: "authorize",
        objectId: request.client.id,
        objectType: "core.oauth_client",
        outcome: "denied",
        reasonCode: "user_denied",
        subsystem: "core.oauth",
      });

      return c.json(
        actionSuccess({
          redirectTo: redirectWithError({
            description: "The user denied the request",
            error: "access_denied",
            redirectUri: request.redirectUri,
            state: request.state,
          }),
        })
      );
    }

    const requested = splitRequestedPermissions(request);
    const offeredGlobal = await listGlobalChoices(userId, requested.globalPermissionIds);

    if (teamIds.length === 0 && offeredGlobal.length === 0) {
      return c.json(
        actionFailure(
          requested.teamPermissionIds.length > 0
            ? { teamIds: [t`Choose at least one team`] }
            : { permissionIds: [t`You don't hold any of the requested permissions`] }
        ),
        400
      );
    }

    const teams = teamIds.length > 0 ? (await listTeamChoices(userId, requested.teamPermissionIds)).filter((choice) => teamIds.includes(choice.id)) : [];
    if (teams.length < new Set(teamIds).size || teams.some((team) => team.permissionIds.length === 0)) {
      return c.json(actionFailure({ teamIds: [t`Nothing can be granted in this team`] }), 400);
    }

    // Only what the teams and user offered: what the client asked for and the user holds. Without
    // a choice, what the consent screen ticks: everything but the `opt_in` permissions. Each
    // team gets the chosen permissions the user holds there.
    const offered = [...new Set([...teams.flatMap((team) => team.permissionIds), ...offeredGlobal])];
    const ticked = chosen ?? offered.filter((permissionId) => getClientPermissionDelegation(getRegisteredPermission(permissionId)!, request.client) !== "opt_in");
    const permissionIds = offered.filter((permissionId) => ticked.includes(permissionId));
    const grantedGlobalPermissionIds = permissionIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global");
    const emptyTeam = teams.find((team) => !team.permissionIds.some((permissionId) => permissionIds.includes(permissionId)));
    if (permissionIds.length === 0 || emptyTeam) {
      return c.json(
        actionFailure({
          permissionIds: [emptyTeam && permissionIds.length > 0 ? t`Choose a permission for ${emptyTeam.name}` : t`Choose at least one permission`],
        }),
        400
      );
    }

    const invalidResourceScope = await findInvalidConsentResourceScope(
      userId,
      new Map(teams.map((team) => [team.id, team.permissionIds.filter((permissionId) => permissionIds.includes(permissionId))])),
      resourceScopes
    );
    if (invalidResourceScope) {
      return c.json(actionFailure({ resourceScopes: [t`Choose again what the app has access to in each team`] }), 400);
    }

    const code = await createAuthorizationCode({
      clientId: request.client.id,
      codeChallenge: request.codeChallenge,
      permissionIds,
      redirectUri: request.redirectUri,
      resources: request.resources,
      resourceScopes,
      teamIds: teams.map((team) => team.id),
      userId,
    });
    await Promise.all([
      ...teams.map((team) =>
        audit(c, {
          action: "grant_access",
          metadata: {
            permissionIds: team.permissionIds.filter((permissionId) => permissionIds.includes(permissionId)),
            // Only when the user limited the app in this team
            ...(resourceScopes.some((resourceScope) => resourceScope.teamId === team.id)
              ? {
                  resourceScopes: resourceScopes
                    .filter((resourceScope) => resourceScope.teamId === team.id)
                    .map(({ resourceIds, resourceType }) => ({ resourceIds, resourceType })),
                }
              : {}),
          },
          objectId: request.client.id,
          objectType: "core.oauth_client",
          subsystem: "core.oauth",
          teamId: team.id,
        })
      ),
      ...(grantedGlobalPermissionIds.length > 0
        ? [
            audit(c, {
              action: "grant_access",
              metadata: { permissionIds: grantedGlobalPermissionIds },
              objectId: request.client.id,
              objectType: "core.oauth_client",
              subsystem: "core.oauth",
              teamId: null,
            }),
          ]
        : []),
    ]);

    return c.json(
      actionSuccess({
        redirectTo: buildRedirect(request.redirectUri, { code, iss: process.env.BASE_URL!, state: request.state }),
      })
    );
  }
);

export type OAuthAuthorize = typeof _getAuthorization | typeof _getAuthorizationResources | typeof _decideAuthorization;

export default server;
