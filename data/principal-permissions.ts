import { listGrantGlobalPermissionIds, listGrantPermissionGrants } from "@core/data/oauth-grants";
import { apiKeys, principalGlobalPermissions, principalPermissionResourceScopes, principalPermissions } from "@core/db/schema";
import type { CredentialResourceScope, PermissionGrant, ResourceScope, ScopedResource } from "@core/lib/permissions";
import {
  credentialResourceScopes,
  effectivePermissionGrants,
  getDelegablePermission,
  getRegisteredPermission,
  getResourceScopeType,
  resourceScopeContains,
  resourceScopeCovers,
  ALL_RESOURCE_SCOPE,
  teamPermissionGrants,
} from "@core/lib/permissions";
import { CLIENT_ASSERTION_KEY_NAME } from "@core/lib/oauth/client-assertion-key";
import { db } from "@recommand/db";
import { and, eq, inArray, notExists } from "drizzle-orm";
import type { PermissionReader } from "./permissions";
import {
  hasGlobalPermission,
  hasPermission,
  listExplicitGlobalPermissionIds,
  listMemberTeamPermissionIds,
  listOwnerGlobalPermissionIds,
  listOwnerTeamPermissionIds,
  NotAuthorizedError,
  PermissionNotRegisteredError,
} from "./permissions";

export type ActorPrincipal =
  | { type: "user"; userId: string }
  // `ownerIsAdmin`: the key acts with its owner's admin access, which a key issued for a team's signed assertion never does
  | { apiKeyId: string; ownerIsAdmin: boolean; ownerUserId: string; teamId: string; type: "api_key" }
  // `permissionGrants`: what the grant holds in the team, when the request already loaded it
  | { globalPermissionIds?: string[]; grantId: string; permissionGrants?: PermissionGrant[]; type: "oauth_grant"; userId: string };

/** A resource scope that can't be put on a permission: the wrong kind of resource, none at all, or one the team doesn't have. */
export class InvalidResourceScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidResourceScopeError";
  }
}

/**
 * Whether a key's owner holds a team permission for the key to use. Only a key that acts with its
 * owner's admin access gets every team permission through it; any other key, such as one issued for
 * a team's signed assertion, gets what its owner holds as a member of the team.
 */
const holdsOwnerTeamPermission = async (principal: Extract<ActorPrincipal, { type: "api_key" }>, teamId: string, permissionId: string) =>
  principal.ownerIsAdmin
    ? hasPermission(principal.ownerUserId, teamId, permissionId)
    : (await listMemberTeamPermissionIds(principal.ownerUserId, teamId)).includes(permissionId);

/**
 * The resources a principal's team permission reaches in a team, or `null` when it doesn't hold
 * the permission there. A user holds a permission for the whole team. An API key or OAuth grant
 * holds one for what it was given reaches, while the key's owner or the grant's user still holds it.
 */
export const getPrincipalResourceScope = async (
  principal: ActorPrincipal,
  teamId: string,
  permissionId: string
): Promise<ResourceScope | null> => {
  if (principal.type === "user") {
    return (await hasPermission(principal.userId, teamId, permissionId)) ? ALL_RESOURCE_SCOPE : null;
  }

  if (principal.type === "api_key") {
    // A key acts in its own team; only an admin's key reaches other teams
    if (getRegisteredPermission(permissionId)?.scope !== "team" || (principal.teamId !== teamId && !principal.ownerIsAdmin)) {
      return null;
    }

    // All of the key's grants, not only this one: what the others are limited to counts for it too
    const grant = (await listPrincipalPermissionGrants("api_key", principal.apiKeyId)).find((candidate) => candidate.permissionId === permissionId);
    if (!grant) {
      return null;
    }

    return (await holdsOwnerTeamPermission(principal, teamId, permissionId)) ? grant.resourceScope : null;
  }

  if (principal.type === "oauth_grant") {
    // Also refuses a permission whose delegation changed after the consent
    if (!getDelegablePermission(permissionId)) {
      return null;
    }

    const granted = (principal.permissionGrants ?? (await listGrantPermissionGrants(principal.grantId)).get(teamId) ?? []).find(
      (grant) => grant.permissionId === permissionId
    );
    if (!granted) {
      return null;
    }

    // Unlike an API key, never through the admin bypass: an OAuth token carries
    // at most what its user holds as a member of the team
    return (await listMemberTeamPermissionIds(principal.userId, teamId)).includes(permissionId) ? granted.resourceScope : null;
  }

  throw new Error("Invalid principal type");
};

/**
 * Whether a principal holds a team permission for what a request acts on. Without a `resource`,
 * it must hold the permission for the whole team: a grant limited to some resources is refused,
 * so a check that names no resource never lets such a grant reach the others.
 */
export const hasPrincipalPermission = async (
  principal: ActorPrincipal,
  teamId: string,
  permissionId: string,
  resource?: ScopedResource | null
): Promise<boolean> => resourceScopeCovers(await getPrincipalResourceScope(principal, teamId, permissionId), resource);

/**
 * The team permissions a principal holds in a team, each with the resources it reaches, as
 * `getPrincipalResourceScope` decides them one at a time, for a caller that needs them all.
 */
export const listPrincipalTeamPermissionGrants = async (principal: ActorPrincipal, teamId: string): Promise<PermissionGrant[]> => {
  if (principal.type === "user") {
    return teamPermissionGrants(await listOwnerTeamPermissionIds(principal.userId, teamId));
  }

  if (principal.type === "oauth_grant") {
    const [granted, held] = await Promise.all([
      principal.permissionGrants ?? listGrantPermissionGrants(principal.grantId).then((byTeam) => byTeam.get(teamId) ?? []),
      listMemberTeamPermissionIds(principal.userId, teamId),
    ]);

    return granted.filter(({ permissionId }) => !!getDelegablePermission(permissionId) && held.includes(permissionId));
  }

  // A key acts in its own team; only an admin's key reaches other teams
  if (principal.teamId !== teamId && !principal.ownerIsAdmin) {
    return [];
  }

  const [stored, owned] = await Promise.all([
    // Stored in the key's own team, wherever it acts
    listPrincipalPermissionGrants("api_key", principal.apiKeyId),
    (principal.ownerIsAdmin ? listOwnerTeamPermissionIds : listMemberTeamPermissionIds)(principal.ownerUserId, teamId),
  ]);

  return stored.filter(({ permissionId }) => getRegisteredPermission(permissionId)?.scope === "team" && owned.includes(permissionId));
};

/**
 * The team permissions a principal holds for the whole of a team, as `hasPrincipalPermission`
 * decides them one at a time without a resource, for a caller that checks several at once. A
 * permission the principal holds for some resources only is left out.
 */
export const listPrincipalTeamPermissionIds = async (principal: ActorPrincipal, teamId: string): Promise<string[]> => {
  if (principal.type === "user") {
    return listOwnerTeamPermissionIds(principal.userId, teamId);
  }

  return (await listPrincipalTeamPermissionGrants(principal, teamId))
    .filter(({ resourceScope }) => resourceScope.access === "all")
    .map(({ permissionId }) => permissionId);
};

/**
 * Whether a principal holds a global permission. An API key or first-party OAuth
 * grant holds one it was given while its owner/user still holds it, as for team
 * permissions; a grant only while its user was given it explicitly.
 */
export const hasPrincipalGlobalPermission = async (principal: ActorPrincipal, permissionId: string): Promise<boolean> => {
  if (principal.type === "user") {
    return hasGlobalPermission(principal.userId, permissionId);
  }

  if (getRegisteredPermission(permissionId)?.scope !== "global") {
    return false;
  }

  if (principal.type === "oauth_grant") {
    const granted = principal.globalPermissionIds
      ? principal.globalPermissionIds.includes(permissionId)
      : (await listGrantGlobalPermissionIds(principal.grantId)).includes(permissionId);
    if (!granted) {
      return false;
    }

    // Unlike an API key, never through the admin bypass: an OAuth token carries
    // at most the global permissions its user was given
    return (await listExplicitGlobalPermissionIds(principal.userId)).includes(permissionId);
  }

  if (!(await listPrincipalGlobalPermissionIds("api_key", principal.apiKeyId)).includes(permissionId)) {
    return false;
  }

  return hasGlobalPermission(principal.ownerUserId, permissionId);
};

export type PrincipalType = "api_key" | "oauth_grant";
export type PrincipalPermission = typeof principalPermissions.$inferSelect;

type StoredPermissionGrant = PermissionGrant & { principalId: string };

/**
 * The grants of whole principals, in every team or in one, each with its resource scope as
 * `effectivePermissionGrants` gives it. A grant limited to resources lists the ones stored for
 * the kind of resource its permission can be limited to. One whose permission can no longer be
 * limited to resources is left out, as it reaches nothing. Never a part of a principal's grants
 * in a team: what one of them reaches depends on the others.
 */
const listPermissionGrants = async (
  principalType: PrincipalType,
  principalIds: string[],
  teamId?: string,
  reader: PermissionReader = db
): Promise<StoredPermissionGrant[]> => {
  const where = and(
    eq(principalPermissions.principalType, principalType),
    inArray(principalPermissions.principalId, principalIds),
    teamId === undefined ? undefined : eq(principalPermissions.teamId, teamId)
  );
  const rows = await reader
    .select({
      permissionId: principalPermissions.permissionId,
      principalId: principalPermissions.principalId,
      principalType: principalPermissions.principalType,
      resourceScopeAccess: principalPermissions.resourceScopeAccess,
      teamId: principalPermissions.teamId,
    })
    .from(principalPermissions)
    .where(where);
  const limited = rows.filter((row) => row.resourceScopeAccess === "selected");
  const resources = limited.length === 0
    ? []
    : await reader
      .select({
        permissionId: principalPermissionResourceScopes.permissionId,
        principalId: principalPermissionResourceScopes.principalId,
        principalType: principalPermissionResourceScopes.principalType,
        resourceId: principalPermissionResourceScopes.resourceId,
        resourceType: principalPermissionResourceScopes.resourceType,
        teamId: principalPermissionResourceScopes.teamId,
      })
      .from(principalPermissionResourceScopes)
      .where(
        and(
          inArray(principalPermissionResourceScopes.principalId, [...new Set(limited.map((row) => row.principalId))]),
          inArray(principalPermissionResourceScopes.permissionId, [...new Set(limited.map((row) => row.permissionId))])
        )
      );

  const stored = rows.flatMap((row) => {
    if (row.resourceScopeAccess === "all") {
      return [{ permissionId: row.permissionId, principalId: row.principalId, resourceScope: ALL_RESOURCE_SCOPE, teamId: row.teamId }];
    }

    const resourceType = getRegisteredPermission(row.permissionId)?.resourceScopeType;
    if (!resourceType) {
      return [];
    }

    return [{
      permissionId: row.permissionId,
      principalId: row.principalId,
      teamId: row.teamId,
      resourceScope: {
        resourceIds: resources
          .filter(
            (resource) =>
              resource.principalType === row.principalType &&
              resource.principalId === row.principalId &&
              resource.teamId === row.teamId &&
              resource.permissionId === row.permissionId &&
              resource.resourceType === resourceType
          )
          .map((resource) => resource.resourceId)
          .toSorted(),
        resourceType,
        access: "selected" as const,
      },
    }];
  });

  // One principal's grants in one team at a time
  return [...Map.groupBy(stored, ({ principalId, teamId: storedTeamId }) => JSON.stringify([principalId, storedTeamId])).values()].flatMap(
    (principalGrants) => effectivePermissionGrants(principalGrants).map((grant) => ({ ...grant, principalId: principalGrants[0].principalId }))
  );
};

// A key's permissions are stored in its own team and apply wherever the key may
// act: its own team, or, for an admin's key, any team
export const listPrincipalPermissionGrants = async (
  principalType: PrincipalType,
  principalId: string,
  reader: PermissionReader = db
): Promise<PermissionGrant[]> =>
  (await listPermissionGrants(principalType, [principalId], undefined, reader)).map(({ permissionId, resourceScope }) => ({ permissionId, resourceScope }));

// A stored id no package registers any more, such as one the migration copied
// from the owner, is no permission, so it isn't listed
const isGlobalPermission = (permissionId: string) => getRegisteredPermission(permissionId)?.scope === "global";

// A key issued for a team's signed assertion holds no global permission, whatever is stored for it: the
// migrations that gave existing keys those of their owner didn't leave these keys out
const isNotOfClientAssertionKey = () =>
  notExists(
    db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.id, principalGlobalPermissions.principalId), eq(apiKeys.type, "jwt"), eq(apiKeys.name, CLIENT_ASSERTION_KEY_NAME)))
  );

export const listPrincipalGlobalPermissionIds = async (
  principalType: PrincipalType,
  principalId: string,
  reader: PermissionReader = db
): Promise<string[]> => {
  const rows = await reader
    .select({ permissionId: principalGlobalPermissions.permissionId })
    .from(principalGlobalPermissions)
    .where(
      and(
        eq(principalGlobalPermissions.principalType, principalType),
        eq(principalGlobalPermissions.principalId, principalId),
        isNotOfClientAssertionKey()
      )
    );

  return rows.map((row) => row.permissionId).filter(isGlobalPermission);
};

export const listPrincipalGlobalPermissionsForIds = async (
  principalType: PrincipalType,
  principalIds: string[]
): Promise<Map<string, string[]>> => {
  if (principalIds.length === 0) {
    return new Map();
  }

  const rows = await db
    .select({
      permissionId: principalGlobalPermissions.permissionId,
      principalId: principalGlobalPermissions.principalId,
    })
    .from(principalGlobalPermissions)
    .where(
      and(
        eq(principalGlobalPermissions.principalType, principalType),
        inArray(principalGlobalPermissions.principalId, principalIds),
        isNotOfClientAssertionKey()
      )
    );

  return new Map(
    principalIds.map((id) => [
      id,
      rows.filter((row) => row.principalId === id).map((row) => row.permissionId).filter(isGlobalPermission),
    ])
  );
};

export const listPrincipalPermissionGrantsForIds = async (
  principalType: PrincipalType,
  principalIds: string[],
  teamId: string
): Promise<Map<string, PermissionGrant[]>> => {
  if (principalIds.length === 0) {
    return new Map();
  }

  const grants = await listPermissionGrants(principalType, principalIds, teamId);

  return new Map(
    principalIds.map((id) => [
      id,
      grants
        .filter((grant) => grant.principalId === id)
        .map(({ permissionId, resourceScope }) => ({ permissionId, resourceScope })),
    ])
  );
};

/** Whether a principal was given the team permission for the whole team, not for some resources only. */
export const hasStoredPrincipalPermission = async (
  principalType: PrincipalType,
  principalId: string,
  permissionId: string
): Promise<boolean> =>
  (await listPrincipalPermissionGrants(principalType, principalId)).some(
    (grant) => grant.permissionId === permissionId && grant.resourceScope.access === "all"
  );

/**
 * Takes a resource that no longer exists out of every grant limited to it. Such a grant keeps
 * its other resources, and reaches nothing once none are left: it never widens to the team.
 */
export const removeResourceFromResourceScopes = async (
  resource: ScopedResource,
  executor: Pick<typeof db, "delete"> = db
): Promise<void> => {
  await executor
    .delete(principalPermissionResourceScopes)
    .where(and(eq(principalPermissionResourceScopes.resourceType, resource.type), eq(principalPermissionResourceScopes.resourceId, resource.id)));
};

export type PermissionWriter = Pick<typeof db, "delete" | "insert" | "select">;

/**
 * Replaces the permissions of a key: its team permissions in its team, and its global permissions.
 * Without `permissionIds`, the key gets every team permission its owner holds, and no more than the
 * key acting for them, but no global permission. `resourceScopes` limits the key to some of the
 * team's resources of a kind, and every permission it gets about that kind reaches only those.
 * Without one for a kind, the key reaches the most its creator can give: the whole team, or what
 * the key acting for them is limited to. With `withoutAdminAccess`, an admin owner can give only
 * what they hold as a member of the team. Returns what the key now holds.
 */
export const setPrincipalPermissions = async (input: {
  actorApiKeyId?: string;
  actorUserId: string;
  ownerUserId: string;
  permissionIds?: string[];
  principalId: string;
  principalType: PrincipalType;
  resourceScopes?: CredentialResourceScope[];
  teamId: string;
  withoutAdminAccess?: boolean;
}, executor?: PermissionWriter): Promise<{ permissionIds: string[]; resourceScopes: CredentialResourceScope[] }> => {
  const write = async (tx: PermissionWriter) => {
    const ownerTeamIds = await (input.withoutAdminAccess ? listMemberTeamPermissionIds : listOwnerTeamPermissionIds)(input.ownerUserId, input.teamId, tx);
    const ownerIds = [
      ...ownerTeamIds,
      ...(await (input.withoutAdminAccess ? listExplicitGlobalPermissionIds : listOwnerGlobalPermissionIds)(input.ownerUserId, tx)),
    ];
    const actorKey = input.actorApiKeyId
      ? {
        globalIds: await listPrincipalGlobalPermissionIds("api_key", input.actorApiKeyId, tx),
        grants: new Map(
          (await listPrincipalPermissionGrants("api_key", input.actorApiKeyId, tx)).map((grant) => [grant.permissionId, grant.resourceScope])
        ),
      }
      : null;

    const resourceScopes = input.resourceScopes ?? [];
    resourceScopes.forEach((resourceScope, index) => {
      if (!getResourceScopeType(resourceScope.resourceType)) {
        throw new InvalidResourceScopeError(`A key can't be limited to "${resourceScope.resourceType}" resources`);
      }

      if (resourceScopes.findIndex((other) => other.resourceType === resourceScope.resourceType) !== index) {
        throw new InvalidResourceScopeError(`"${resourceScope.resourceType}" resources are listed more than once`);
      }

      if (resourceScope.access === "selected" && resourceScope.resourceIds.length === 0) {
        throw new InvalidResourceScopeError(`The key is limited to "${resourceScope.resourceType}" resources but lists none`);
      }
    });

    // A global permission reaches beyond the team, so a key only gets one that is asked for
    const requestedIds = [...new Set(input.permissionIds ?? ownerTeamIds.filter((permissionId) => !actorKey || actorKey.grants.has(permissionId)))];
    const grants = requestedIds.map((permissionId): PermissionGrant => {
      const permission = getRegisteredPermission(permissionId);
      if (!permission) {
        throw new PermissionNotRegisteredError(permissionId);
      }

      const stated = permission.scope === "team" ? resourceScopes.find(({ resourceType }) => resourceType === permission.resourceScopeType) : undefined;
      if (stated?.access === "selected") {
        return { permissionId, resourceScope: { resourceIds: [...new Set(stated.resourceIds)].toSorted(), resourceType: stated.resourceType, access: "selected" } };
      }

      // Without a resource scope for its kind, the most the creator can give
      return { permissionId, resourceScope: (stated ? undefined : actorKey?.grants.get(permissionId)) ?? ALL_RESOURCE_SCOPE };
    });
    const unused = resourceScopes.find(
      (resourceScope) =>
        resourceScope.access === "selected" &&
        !grants.some(({ resourceScope: granted }) => granted.access === "selected" && granted.resourceType === resourceScope.resourceType)
    );
    if (unused) {
      throw new InvalidResourceScopeError(`None of the key's permissions is about "${unused.resourceType}" resources`);
    }

    grants.forEach(({ permissionId, resourceScope }) => {
      if (actorKey) {
        const actorResourceScope = actorKey.grants.get(permissionId);
        const held = actorResourceScope ? resourceScopeContains(actorResourceScope, resourceScope) : actorKey.globalIds.includes(permissionId);
        if (!held) {
          throw new NotAuthorizedError("API keys cannot grant permissions they do not have");
        }
      }

      if (!ownerIds.includes(permissionId)) {
        throw new NotAuthorizedError(
          "API keys can only have a subset of the creating user's permissions"
        );
      }
    });

    // Only once the caller may give these grants, so the answer tells no one else which resources the team has
    const resourceTypes = [...new Set(grants.flatMap(({ resourceScope }) => (resourceScope.access === "selected" ? [resourceScope.resourceType] : [])))];
    const teamResourceIds = new Map(
      await Promise.all(
        resourceTypes.map(async (resourceType) => {
          const resources = (await getResourceScopeType(resourceType)?.listResources(input.teamId)) ?? [];

          return [resourceType, resources.map(({ id }) => id)] as const;
        })
      )
    );
    grants.forEach(({ resourceScope }) => {
      if (resourceScope.access !== "selected") {
        return;
      }

      const known = teamResourceIds.get(resourceScope.resourceType) ?? [];
      const unknownId = resourceScope.resourceIds.find((resourceId) => !known.includes(resourceId));
      if (unknownId) {
        throw new InvalidResourceScopeError(`"${unknownId}" is not one of the team's "${resourceScope.resourceType}" resources`);
      }
    });

    // Removes the resources of the grants with them
    await tx
      .delete(principalPermissions)
      .where(
        and(
          eq(principalPermissions.principalType, input.principalType),
          eq(principalPermissions.principalId, input.principalId),
          eq(principalPermissions.teamId, input.teamId)
        )
      );
    await tx
      .delete(principalGlobalPermissions)
      .where(
        and(
          eq(principalGlobalPermissions.principalType, input.principalType),
          eq(principalGlobalPermissions.principalId, input.principalId)
        )
      );

    const globalIds = grants
      .map(({ permissionId }) => permissionId)
      .filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global");
    const teamGrants = grants.filter(({ permissionId }) => !globalIds.includes(permissionId));
    if (teamGrants.length > 0) {
      await tx.insert(principalPermissions).values(
        teamGrants.map(({ permissionId, resourceScope }) => ({
          grantedByUserId: input.actorUserId,
          permissionId,
          principalId: input.principalId,
          principalType: input.principalType,
          resourceScopeAccess: resourceScope.access,
          teamId: input.teamId,
        }))
      );
    }

    const resources = teamGrants.flatMap(({ permissionId, resourceScope }) =>
      resourceScope.access === "selected"
        ? resourceScope.resourceIds.map((resourceId) => ({
          permissionId,
          principalId: input.principalId,
          principalType: input.principalType,
          resourceId,
          resourceType: resourceScope.resourceType,
          teamId: input.teamId,
        }))
        : []
    );
    if (resources.length > 0) {
      await tx.insert(principalPermissionResourceScopes).values(resources);
    }

    if (globalIds.length > 0) {
      await tx.insert(principalGlobalPermissions).values(
        globalIds.map((permissionId) => ({
          grantedByUserId: input.actorUserId,
          permissionId,
          principalId: input.principalId,
          principalType: input.principalType,
        }))
      );
    }

    return {
      permissionIds: [...teamGrants.map(({ permissionId }) => permissionId), ...globalIds],
      resourceScopes: credentialResourceScopes(teamGrants),
    };
  };

  return executor ? write(executor) : db.transaction(write);
};
