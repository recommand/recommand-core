import type { ConnectedApp } from "@core/data/oauth-grants";
import { disconnectApp, listConnectedApps } from "@core/data/oauth-grants";
import { describeErrorResponse, describeSuccessResponse } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import { requireAuth } from "@core/lib/auth-middleware";
import { permissionDelegationSchema } from "./responses";
import { getClientPermissionDelegation, getDelegablePermission, getRegisteredPermission, getResourceScopeType } from "@core/lib/permissions";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";

const server = new Server();

const connectedAppClientSchema = z
  .object({
    firstParty: z.boolean().openapi({ description: "Whether this is a first-party app." }),
    host: z.string().nullable().openapi({ description: "The host of the client's metadata document, which identifies it; null for a registered client." }),
    id: z.string(),
    name: z.string().nullable(),
    uri: z.string().nullable(),
  })
  .openapi({ ref: "ConnectedAppClient" });

const connectedAppPermissionSchema = z
  .object({
    delegation: permissionDelegationSchema,
    id: z.string(),
    name: z.string(),
    resource: z.string().nullable(),
  })
  .openapi({ ref: "ConnectedAppPermission" });

const connectedAppResourceScopeTypeSchema = z
  .object({
    id: z.string().openapi({ description: "The id of the kind of resource." }),
    name: z.string().openapi({ description: "What the resources are called, in plural." }),
    resources: z
      .array(z.object({ id: z.string(), name: z.string() }).openapi({ ref: "ConnectedAppResource" }))
      .openapi({ description: "The resources of this kind the app is limited to in the team, with their names." }),
  })
  .openapi({ ref: "ConnectedAppResourceScopeType" });

const connectedAppTeamSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    permissions: z.array(connectedAppPermissionSchema),
    resourceScopeTypes: z.array(connectedAppResourceScopeTypeSchema).openapi({
      description: "The kinds of resource the app is limited to in this team: its permissions about that kind reach only the resources listed. Empty when it reaches the whole team.",
    }),
  })
  .openapi({ ref: "ConnectedAppTeam" });

const connectedAppSchema = z
  .object({
    client: connectedAppClientSchema,
    connectedAt: z.string().datetime(),
    globalPermissions: z.array(connectedAppPermissionSchema),
    lastUsedAt: z.string().datetime().nullable(),
    teams: z.array(connectedAppTeamSchema),
  })
  .openapi({ ref: "ConnectedApp" });

/**
 * The kinds of resource an app is limited to in a team, with the names of the resources it reaches.
 * The user gave the app those, so they are named whether or not the user can still see them; one
 * that no longer has a name shows by its id. An app the user connected more than once shows what
 * its grants reach together: a kind one of them reaches for the whole team isn't listed as limited.
 */
const listLimitedResourceScopeTypes = async (team: ConnectedApp["teams"][number]) => {
  const byResourceType = Map.groupBy(
    team.permissionGrants.filter(({ permissionId }) => getRegisteredPermission(permissionId)?.resourceScopeType),
    ({ permissionId }) => getRegisteredPermission(permissionId)?.resourceScopeType ?? ""
  );
  const limited = [...byResourceType].flatMap(([resourceType, permissionGrants]) => {
    const resourceScopes = permissionGrants.flatMap(({ resourceScope }) => (resourceScope.access === "selected" ? [resourceScope] : []));

    return resourceScopes.length === permissionGrants.length ? [[resourceType, resourceScopes] as const] : [];
  });

  return Promise.all(
    limited.map(async ([resourceType, resourceScopes]) => {
      const type = getResourceScopeType(resourceType);
      const resourceIds = [...new Set(resourceScopes.flatMap((resourceScope) => resourceScope.resourceIds))];
      const names = new Map(resourceIds.length > 0 && type ? (await type.listResources(team.id)).map(({ id, name }) => [id, name]) : []);

      return {
        id: resourceType,
        name: type?.name ?? resourceType,
        resources: resourceIds.map((id) => ({ id, name: names.get(id) ?? id })).toSorted((a, b) => a.name.localeCompare(b.name)),
      };
    })
  );
};

/** The apps the user connected, with the teams and permissions each can reach. */
const _getConnectedApps = server.get(
  "/oauth/connected-apps",
  describeRoute({
    description: "List the apps the user connected, newest first, with the teams and permissions each can reach.",
    hide: true,
    operationId: "listConnectedApps",
    responses: {
      ...describeSuccessResponse("The connected apps", z.object({ apps: z.array(connectedAppSchema) })),
      ...describeErrorResponse(403, "Only a signed-in browser session can list connected apps"),
    },
    summary: "List Connected Apps",
    tags: ["OAuth"],
  }),
  requireAuth({ browserSessionOnly: true }),
  async (c) => {
    const apps = await listConnectedApps(c.get("user").id);
    const listed = await Promise.all(
      apps.map(async (app) => ({
        client: {
          firstParty: app.client.kind === "first_party",
          host: URL.canParse(app.client.id) ? new URL(app.client.id).host : null,
          id: app.client.id,
          name: app.client.name,
          uri: app.client.clientUri,
        },
        connectedAt: app.connectedAt.toISOString(),
        globalPermissions: app.globalPermissionIds.map((permissionId) => {
          const permission = getRegisteredPermission(permissionId);

          return {
            delegation: permission ? getClientPermissionDelegation(permission, app.client) : ("all" as const),
            id: permissionId,
            name: permission?.name ?? permissionId,
            resource: permission?.resource ?? null,
          };
        }),
        lastUsedAt: app.lastUsedAt?.toISOString() ?? null,
        teams: await Promise.all(
          app.teams.map(async (team) => ({
            id: team.id,
            name: team.name,
            // A permission that is no longer delegable was already taken from the grant
            permissions: team.permissionGrants.map(({ permissionId }) => {
              const permission = getDelegablePermission(permissionId);

              return {
                delegation: permission ? getClientPermissionDelegation(permission, app.client) : ("all" as const),
                id: permissionId,
                name: permission?.name ?? permissionId,
                resource: permission?.resource ?? null,
              };
            }),
            resourceScopeTypes: await listLimitedResourceScopeTypes(team),
          }))
        ),
      }))
    );

    return c.json(actionSuccess({ apps: listed }));
  }
);

/**
 * Disconnects an app: every grant the user gave it is deleted, and its tokens
 * stop working at once. The client ID is a query parameter, since it can be a URL.
 */
const _disconnectApp = server.delete(
  "/oauth/connected-apps",
  describeRoute({
    description: "Delete every grant the user gave an app, so its tokens stop working at once.",
    hide: true,
    operationId: "disconnectApp",
    responses: {
      ...describeSuccessResponse("The app was disconnected"),
      ...describeErrorResponse(403, "Only a signed-in browser session can disconnect an app"),
      ...describeErrorResponse(404, "The user didn't connect this app"),
    },
    summary: "Disconnect an App",
    tags: ["OAuth"],
  }),
  requireAuth({ browserSessionOnly: true }),
  withTranslation(),
  zodValidator("query", z.object({ clientId: z.string() })),
  async (c) => {
    const t = c.get("t");
    const grantIds = await disconnectApp(c.get("user").id, c.req.valid("query").clientId);
    if (grantIds.length === 0) {
      return c.json(actionFailure(t`Connected app not found`), 404);
    }

    await Promise.all(
      grantIds.map((grantId) =>
        audit(c, {
          action: "revoke_access",
          objectId: grantId,
          objectType: "core.oauth_grant",
          reasonCode: "user_revoked",
          subsystem: "core.oauth",
        })
      )
    );

    return c.json(actionSuccess());
  }
);

export type OAuthConnectedApps = typeof _getConnectedApps | typeof _disconnectApp;

export default server;
