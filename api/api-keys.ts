import { zodValidator } from "@recommand/lib/zod-validator";
import type { Context } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server } from "@recommand/lib/api";
import type { ApiKeyWithPermissions } from "@core/data/api-keys";
import { createApiKey, deleteApiKey, getApiKeys, getApiKeyCreationStatus, getAvailableApiKeyPermissions, setApiKeyPermissions } from "@core/data/api-keys";
import {
  NotAuthorizedError,
  PermissionNotRegisteredError,
} from "@core/data/permissions";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { MAX_API_KEY_EXPIRES_IN_SECONDS } from "@core/lib/api-key-expiry";
import { InvalidResourceScopeError } from "@core/data/principal-permissions";
import {
  describeErrorResponse,
  describeSuccessResponse,
  insufficientPermissionBody,
  permissionScopeSchema,
  resourceScopeSchema,
} from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import { CLIENT_ASSERTION_KEY_NAME } from "@core/lib/oauth/client-assertion-key";
import { getRegisteredResourceScopeTypes, getResourceScopeType, resourceScopeCovers } from "@core/lib/permissions";
import { getRequestResourceScope, requirePermission } from "@core/lib/permissions/permission-middleware";

const server = new Server();

// A key with this name is taken for one issued for a team's signed assertion, which can do less
const requestedNameSchema = z.string().refine((name) => name !== CLIENT_ASSERTION_KEY_NAME, {
  message: "This name is reserved for keys issued for a signed assertion. Choose another name.",
});

const requestedPermissionIdsSchema = z.array(z.string()).optional().openapi({
  description: "The ids of the team and global permissions for the key.",
});

const requestedResourceScopesSchema = z.array(resourceScopeSchema).max(20).optional().openapi({
  description:
    "Limits the key to some of the team's resources: one entry for each kind of resource to limit. It applies to every permission of the key that is about that kind of resource, and an entry with `access` `selected` lists at least one. A kind without an entry gets the most the caller can give: the whole team, or what the key they authenticate with is limited to.",
});

const heldPermissionIdsDescription =
  "The ids of the team and global permissions the key holds. `resourceScopes` says which of the team's resources it reaches with them.";

const heldResourceScopesSchema = z.array(resourceScopeSchema).openapi({
  description:
    "Which of the team's resources the key reaches, with one entry for each kind of resource its permissions are about, sorted by kind. An entry with `access` `all` says outright that the key isn't limited for that kind.",
});

export const createApiKeyBodySchema = z.discriminatedUnion("type", [
  z.object({
    expiresInSeconds: z.number().int().min(1).max(MAX_API_KEY_EXPIRES_IN_SECONDS).optional().openapi({
      description: "Seconds until the key expires. Without it, the key doesn't expire.",
    }),
    name: requestedNameSchema,
    permissionIds: requestedPermissionIdsSchema,
    resourceScopes: requestedResourceScopesSchema,
    type: z.literal("basic"),
  }),
  z.object({
    expiresInSeconds: z
      .number()
      .int()
      .min(1)
      .max(MAX_API_KEY_EXPIRES_IN_SECONDS)
      .default(24 * 60 * 60)
      .openapi({ description: "Seconds until the key expires." }),
    name: requestedNameSchema,
    permissionIds: requestedPermissionIdsSchema,
    resourceScopes: requestedResourceScopesSchema,
    type: z.literal("jwt"),
  }),
]);

/** The answer for permissions that can't be put on a key, or null for any other error. */
const permissionFailure = (error: unknown) => {
  if (error instanceof PermissionNotRegisteredError || error instanceof InvalidResourceScopeError) {
    return { body: actionFailure(error), status: 400 as const };
  }

  if (error instanceof NotAuthorizedError) {
    // The caller asked for a permission they don't hold, so it answers like a missing one
    return { body: { ...actionFailure(error), code: "insufficient_permission" as const }, status: 403 as const };
  }

  return null;
};

const apiKeyTypeSchema = z.enum(["basic", "jwt"]).openapi({ description: "How the key authenticates.", ref: "ApiKeyType" });

const createdApiKeySchema = z
  .object({
    expiresAt: z.string().nullable().openapi({ description: "When the key expires, or `null` if it doesn't." }),
    id: z.string().openapi({ description: "The API key's id." }),
    jwt: z.string().optional().openapi({ description: "The token of a `jwt` key, only returned now." }),
    name: z.string().openapi({ description: "The key's name." }),
    permissionIds: z.array(z.string()).openapi({ description: heldPermissionIdsDescription }),
    resourceScopes: heldResourceScopesSchema,
    secret: z.string().optional().openapi({ description: "The secret of a `basic` key, only returned now." }),
    type: apiKeyTypeSchema,
  })
  .openapi({ ref: "CreatedApiKey" });

const permissionIdsSchema = z.array(z.string()).openapi({ description: heldPermissionIdsDescription });

const availablePermissionSchema = z
  .object({
    description: z.string().optional().openapi({ description: "What the permission allows." }),
    id: z.string().openapi({ description: "The permission's id, such as `core.api_keys.read`." }),
    name: z.string().openapi({ description: "The permission's name." }),
    resource: z.string().optional().openapi({ description: "What the permission is about, such as `API keys`." }),
    resourceScopeType: z.string().optional().openapi({
      description: "The id of the kind of resource the permission is about: a key limited to some resources of that kind reaches only those with it. Absent for a permission that is only given for the whole team.",
    }),
    scope: permissionScopeSchema,
  })
  .openapi({ ref: "ApiKeyAvailablePermission" });

const apiKeyPermissionsSchema = z
  .object({
    id: z.string().openapi({ description: "The API key's id." }),
    permissionIds: permissionIdsSchema,
    resourceScopes: heldResourceScopesSchema,
  })
  .openapi({ ref: "ApiKeyPermissions" });

const resourceScopeTypeSchema = z
  .object({
    description: z.string().optional().openapi({ description: "What limiting a key to some of these resources does, for whoever chooses them." }),
    id: z.string().openapi({ description: "The id of the kind of resource." }),
    name: z.string().openapi({ description: "What the resources are called, in plural." }),
    notLimitedLabel: z.string().optional().openapi({
      description: "A few words that mark a permission a limit to some of these resources doesn't apply to.",
    }),
    resources: z
      .array(
        z
          .object({
            id: z.string().openapi({ description: "The resource's id." }),
            name: z.string().openapi({ description: "The resource's name." }),
          })
          .openapi({ ref: "ResourceScopeTypeResource" })
      )
      .openapi({ description: "The team's resources of this kind that the credential can see." }),
  })
  .openapi({ ref: "ResourceScopeType" });

/**
 * The keys as the request may see them: a key limited to some resources lists, of those, only the
 * ones the request's own credential can see, as the resources to pick from are. A credential limited
 * to some resources would otherwise learn the IDs of others from the user's other keys.
 */
const withVisibleResourceScopes = async <E extends AuthenticatedUserContext>(c: Context<E>, apiKeys: ApiKeyWithPermissions[]) => {
  const resourceTypes = [...new Set(apiKeys.flatMap(({ resourceScopes }) => resourceScopes.map(({ resourceType }) => resourceType)))];
  const visible = new Map(
    await Promise.all(
      resourceTypes.map(async (resourceType) => {
        const readPermissionId = getResourceScopeType(resourceType)?.readPermissionId;

        return [resourceType, readPermissionId ? await getRequestResourceScope(c, readPermissionId) : null] as const;
      })
    )
  );

  return apiKeys.map((apiKey) => ({
    ...apiKey,
    resourceScopes: apiKey.resourceScopes.map((resourceScope) =>
      resourceScope.access === "selected"
        ? {
            ...resourceScope,
            resourceIds: resourceScope.resourceIds.filter((id) =>
              resourceScopeCovers(visible.get(resourceScope.resourceType) ?? null, { id, type: resourceScope.resourceType })
            ),
          }
        : resourceScope
    ),
  }));
};

const _getApiKeys = server.get(
  "/:teamId/api-keys",
  requireTeamAccess(),
  requirePermission("core.api_keys.read"),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    try {
      const apiKeys = await withVisibleResourceScopes(c, await getApiKeys(c.var.user.id, c.var.team.id));
      return c.json(
        actionSuccess({
          apiKeys,
        })
      );
    } catch (error) {
      return c.json(actionFailure(error as Error), 500);
    }
  }
);

const _createApiKey = server.post(
  "/:teamId/api-keys",
  requireTeamAccess(),
  requirePermission("core.api_keys.write"),
  describeRoute({
    description: "Create an API key for the caller in the team. Without `permissionIds`, it gets all of the caller's permissions in the team, and no more than the key they authenticate with. With `resourceScopes`, it reaches only some of the team's resources.",
    hide: true,
    operationId: "createApiKey",
    responses: {
      ...describeSuccessResponse("The key was created", z.object({ apiKey: createdApiKeySchema })),
      ...describeErrorResponse(400, "A permission is unknown, or the key can't be limited to the resources asked for"),
      // Replaces the 403 `requirePermission` documents, so it names that cause too
      ...describeErrorResponse(
        403,
        "The credential lacks the `core.api_keys.write` permission, or one of the permissions asked for.",
        insufficientPermissionBody
      ),
      ...describeErrorResponse(500, "Failed to create the key"),
    },
    summary: "Create API Key",
    tags: ["API Keys"],
  }),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  zodValidator(
    "json",
    createApiKeyBodySchema
  ),
  async (c) => {
    try {
      const apiKey = await createApiKey({
        user: c.var.user,
        teamId: c.var.team.id,
        name: c.req.valid("json").name,
        type: c.req.valid("json").type,
        expiresInSeconds: c.req.valid("json").expiresInSeconds,
        permissionIds: c.req.valid("json").permissionIds,
        resourceScopes: c.req.valid("json").resourceScopes,
        actorApiKeyId: c.get("apiKey")?.id,
      });
      await audit(c, {
        action: "create",
        subsystem: "core.api_keys",
        objectType: "core.api_key",
        objectId: apiKey.id,
        after: {
          name: apiKey.name,
          type: apiKey.type,
          expiresAt: apiKey.expiresAt?.toISOString() ?? null,
          permissionIds: apiKey.permissionIds,
          resourceScopes: apiKey.resourceScopes,
        },
      });
      return c.json(actionSuccess({ apiKey }));
    } catch (error) {
      const failure = permissionFailure(error);
      if (failure) {
        return c.json(failure.body, failure.status);
      }

      return c.json(actionFailure(error as Error), 500);
    }
  }
);

const _isApiKeyCreationEnabled = server.get(
  "/:teamId/api-keys/is-creation-permitted",
  requireTeamAccess(),
  requirePermission("core.api_keys.read"),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    const status = await getApiKeyCreationStatus(c.var.team.id);
    return c.json(actionSuccess({
      isPermitted: status.permitted,
      reason: status.permitted ? null : status.reason,
    }))
  }
);

const _getAvailableApiKeyPermissions = server.get(
  "/:teamId/api-keys/available-permissions",
  requireTeamAccess(),
  requirePermission("core.api_keys.write"),
  describeRoute({
    description: "List the permissions the caller can put on a key of their own: the ones they hold, and no more than the key they authenticate with.",
    hide: true,
    operationId: "listAvailableApiKeyPermissions",
    responses: {
      ...describeSuccessResponse("The permissions available for a key", z.object({
        permissions: z.array(availablePermissionSchema).openapi({ description: "The available permissions, sorted by id." }),
      })),
      ...describeErrorResponse(500, "Failed to list the available permissions"),
    },
    summary: "List Available API Key Permissions",
    tags: ["API Keys"],
  }),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    try {
      const permissions = await getAvailableApiKeyPermissions(c.var.user.id, c.var.team.id, c.get("apiKey")?.id);

      return c.json(actionSuccess({
        permissions: permissions.map(({ description, id, name, resource, resourceScopeType, scope }) => ({
          description,
          id,
          name,
          resource,
          resourceScopeType,
          scope: scope ?? "team",
        })),
      }));
    } catch (error) {
      return c.json(actionFailure(error as Error), 500);
    }
  }
);

const _getResourceScopeTypes = server.get(
  "/:teamId/api-keys/resource-scope-types",
  requireTeamAccess(),
  requirePermission("core.api_keys.write"),
  describeRoute({
    description: "List the kinds of resource a key can be limited to, each with the team's resources of that kind that the caller can see.",
    hide: true,
    operationId: "listApiKeyResourceScopeTypes",
    responses: {
      ...describeSuccessResponse("The kinds of resource a key can be limited to", z.object({
        resourceScopeTypes: z.array(resourceScopeTypeSchema).openapi({ description: "The kinds of resource, sorted by name." }),
      })),
      ...describeErrorResponse(500, "Failed to list the resource scope types"),
    },
    summary: "List API Key Resource Scope Types",
    tags: ["API Keys"],
  }),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    try {
      const resourceScopeTypes = await Promise.all(
        getRegisteredResourceScopeTypes().map(async ({ description, id, listResources, name, notLimitedLabel, readPermissionId }) => {
          // Only the resources the credential may see: a key limited to some of them doesn't learn the names of the others
          const resourceScope = await getRequestResourceScope(c, readPermissionId);
          const resources = resourceScope ? await listResources(c.var.team.id) : [];

          return {
            description,
            id,
            name,
            notLimitedLabel,
            resources: resources.filter((resource) => resourceScopeCovers(resourceScope, { id: resource.id, type: id })),
          };
        })
      );

      return c.json(actionSuccess({ resourceScopeTypes: resourceScopeTypes.toSorted((a, b) => a.name.localeCompare(b.name)) }));
    } catch (error) {
      return c.json(actionFailure(error as Error), 500);
    }
  }
);

const _setApiKeyPermissions = server.put(
  "/:teamId/api-keys/:apiKeyId/permissions",
  requireTeamAccess(),
  requirePermission("core.api_keys.write"),
  describeRoute({
    description: "Replace the permissions of one of the caller's own API keys. The caller must hold each of them. Without `resourceScopes`, the key stays limited to the resources it was limited to.",
    hide: true,
    operationId: "setApiKeyPermissions",
    responses: {
      ...describeSuccessResponse("The key's permissions were replaced", z.object({ apiKey: apiKeyPermissionsSchema })),
      ...describeErrorResponse(400, "A permission is unknown, or the key can't be limited to the resources asked for"),
      // Replaces the 403 `requirePermission` documents, so it names that cause too
      ...describeErrorResponse(
        403,
        "The credential lacks the `core.api_keys.write` permission, or can't give the key one of these permissions.",
        insufficientPermissionBody
      ),
      ...describeErrorResponse(404, "The API key was not found among the caller's keys"),
      ...describeErrorResponse(500, "Failed to set the permissions"),
    },
    summary: "Set API Key Permissions",
    tags: ["API Keys"],
  }),
  zodValidator(
    "param",
    z.object({
      apiKeyId: z.string(),
      teamId: z.string(),
    })
  ),
  zodValidator(
    "json",
    z.object({
      permissionIds: z.array(z.string()).openapi({ description: "The ids of the team and global permissions for the key." }),
      resourceScopes: requestedResourceScopesSchema.openapi({
        description:
          "Limits the key to some of the team's resources: one entry for each kind of resource to limit, replacing the ones it had. An entry with `access` `all` lifts the limit for that kind. Without this field, the key keeps the limits it had.",
      }),
    })
  ),
  async (c) => {
    try {
      const { permissionIds, resourceScopes } = c.req.valid("json");

      const updated = await setApiKeyPermissions({
        actorApiKeyId: c.get("apiKey")?.id,
        actorUserId: c.var.user.id,
        apiKeyId: c.req.valid("param").apiKeyId,
        permissionIds,
        resourceScopes,
        teamId: c.var.team.id,
      });
      if (!updated) {
        return c.json(actionFailure("API key not found"), 404);
      }

      await audit(c, {
        action: "update",
        after: {
          permissionIds: updated.permissionIds,
          resourceScopes: updated.resourceScopes,
        },
        before: {
          permissionIds: updated.previousPermissionIds,
          resourceScopes: updated.previousResourceScopes,
        },
        objectId: updated.id,
        objectType: "core.api_key",
        subsystem: "core.api_keys",
      });

      return c.json(actionSuccess({ apiKey: { id: updated.id, permissionIds: updated.permissionIds, resourceScopes: updated.resourceScopes } }));
    } catch (error) {
      const failure = permissionFailure(error);
      if (failure) {
        return c.json(failure.body, failure.status);
      }

      return c.json(actionFailure(error as Error), 500);
    }
  }
);

const _deleteApiKey = server.delete(
  "/:teamId/api-keys/:apiKeyId",
  requireTeamAccess(),
  requirePermission("core.api_keys.delete"),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      apiKeyId: z.string(),
    })
  ),
  async (c) => {
    try {
      const apiKeyId = c.req.param("apiKeyId");
      await deleteApiKey(c.var.user.id, c.var.team.id, apiKeyId);
      await audit(c, {
        action: "delete",
        subsystem: "core.api_keys",
        objectType: "core.api_key",
        objectId: apiKeyId,
      });
      return c.json(actionSuccess());
    } catch (error) {
      return c.json(actionFailure(error as Error), 500);
    }
  }
);

export type ApiKeys =
  | typeof _getApiKeys
  | typeof _getAvailableApiKeyPermissions
  | typeof _getResourceScopeTypes
  | typeof _createApiKey
  | typeof _setApiKeyPermissions
  | typeof _deleteApiKey
  | typeof _isApiKeyCreationEnabled;

export default server;
