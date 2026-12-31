import { listExplicitGlobalPermissionIds, listMemberTeamPermissionIds } from "@core/data/permissions";
import {
  oauthClients,
  oauthGrants,
  principalGlobalPermissions,
  principalPermissionResourceScopes,
  principalPermissions,
  teamMembers,
  teams,
} from "@core/db/schema";
import type { ConsentResourceScope, PermissionGrant, ResourceScope } from "@core/lib/permissions";
import {
  ALL_RESOURCE_SCOPE,
  effectivePermissionGrants,
  getClientGrantablePermission,
  getDelegablePermissions,
  getRegisteredPermission,
  getResourceScopeType,
} from "@core/lib/permissions";
import { db } from "@recommand/db";
import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { parseClientIdUrl } from "@core/lib/oauth/client-metadata";
import type { OAuthClient } from "./oauth-clients";

export type OAuthGrant = typeof oauthGrants.$inferSelect;

export class OAuthGrantError extends Error {}

// Removing a member locks their membership first, so a grant made meanwhile either
// waits and then finds the team gone, or is made first and has the team removed
const lockMemberships = (executor: Pick<typeof db, "select">, userId: string, teamIds: string[]) =>
  executor
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, userId), inArray(teamMembers.teamId, teamIds)))
    .for("share");

// How stale a grant's `lastUsedAt` may get, so most requests don't write it
const LAST_USED_INTERVAL_MS = 10 * 60 * 1_000;

/**
 * Why a consent can't be limited to `resourceScopes`, or `null` when it can. Each names a team the
 * consent grants something in and a kind of resource one of the permissions granted there can be
 * limited to, once, with at least one of that team's resources. The user must be able to see those
 * resources as a member of the team, so a consent can't be used to find out which ones exist.
 */
export const findInvalidConsentResourceScope = async (
  userId: string,
  permissionIdsByTeam: Map<string, string[]>,
  resourceScopes: ConsentResourceScope[],
  reader?: Parameters<typeof listMemberTeamPermissionIds>[2]
): Promise<string | null> => {
  const seen = new Set<string>();
  for (const { resourceIds, resourceType, teamId } of resourceScopes) {
    const type = getResourceScopeType(resourceType);
    const granted = permissionIdsByTeam.get(teamId);
    if (!type || !granted) {
      return `Nothing granted can be limited to ${resourceType} in team ${teamId}`;
    }

    if (seen.has(`${teamId}\n${resourceType}`) || resourceIds.length === 0 || new Set(resourceIds).size < resourceIds.length) {
      return `Team ${teamId} needs one list of ${resourceType}, with at least one, each once`;
    }
    seen.add(`${teamId}\n${resourceType}`);

    if (!granted.some((permissionId) => getRegisteredPermission(permissionId)?.resourceScopeType === resourceType)) {
      return `Nothing granted can be limited to ${resourceType} in team ${teamId}`;
    }

    if (!(await listMemberTeamPermissionIds(userId, teamId, reader)).includes(type.readPermissionId)) {
      return `The user can't see the ${resourceType} of team ${teamId}`;
    }

    const existing = new Set((await type.listResources(teamId)).map((resource) => resource.id));
    if (!resourceIds.every((resourceId) => existing.has(resourceId))) {
      return `Team ${teamId} doesn't have every one of these ${resourceType}`;
    }
  }

  return null;
};

/** The resources a permission granted in a team reaches, given what the consent was limited to. */
const consentedResourceScope = (teamId: string, permissionId: string, resourceScopes: ConsentResourceScope[]): ResourceScope => {
  const resourceType = getRegisteredPermission(permissionId)?.resourceScopeType;
  const limit = resourceType
    ? resourceScopes.find((resourceScope) => resourceScope.teamId === teamId && resourceScope.resourceType === resourceType)
    : undefined;

  return limit && resourceType ? { resourceIds: limit.resourceIds.toSorted(), resourceType, access: "selected" } : ALL_RESOURCE_SCOPE;
};

/**
 * Whether a new consent replaces what the client was granted before. A registered client is one
 * install of an app, so consenting to it again is a new choice for that install, which can also
 * narrow it. A first-party client or a client named by its metadata document is the same client on
 * every device it is installed on, each with a grant of its own, so those grants are all kept.
 */
const replacesEarlierGrants = (client: OAuthClient) => client.kind === "dynamic" && !parseClientIdUrl(client.id);

/**
 * Removes the consent's teams from the user's earlier grants to a client, and deletes a grant left
 * without anything, so its tokens stop working. Returns the deleted grants' IDs.
 */
const replaceEarlierGrants = async (tx: Transaction, input: { clientId: string; grantId: string; teamIds: string[]; userId: string }) => {
  const earlierGrantIds = tx
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.userId, input.userId), eq(oauthGrants.clientId, input.clientId), ne(oauthGrants.id, input.grantId)));
  const removed = await tx
    .delete(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, "oauth_grant"),
        inArray(principalPermissions.principalId, earlierGrantIds),
        inArray(principalPermissions.teamId, input.teamIds)
      )
    )
    .returning({ grantId: principalPermissions.principalId });
  const grantIds = [...new Set(removed.map(({ grantId }) => grantId))];
  if (grantIds.length === 0) {
    return [];
  }

  const emptied = await tx
    .delete(oauthGrants)
    .where(
      and(
        inArray(oauthGrants.id, grantIds),
        notExists(
          tx
            .select({ permissionId: principalPermissions.permissionId })
            .from(principalPermissions)
            .where(and(eq(principalPermissions.principalType, "oauth_grant"), eq(principalPermissions.principalId, oauthGrants.id)))
        ),
        notExists(
          tx
            .select({ permissionId: principalGlobalPermissions.permissionId })
            .from(principalGlobalPermissions)
            .where(and(eq(principalGlobalPermissions.principalType, "oauth_grant"), eq(principalGlobalPermissions.principalId, oauthGrants.id)))
        )
      )
    )
    .returning({ id: oauthGrants.id });

  return emptied.map(({ id }) => id);
};

/**
 * Records a user's consent for a client: the requested permissions in each team
 * the user picked. Per team, the grant gets the permissions the user holds there
 * as a member, and of the global ones those the user was given explicitly, so an
 * admin's consent carries no admin access. A permission that isn't delegable or
 * that the client may not be granted, or a team the user can't grant anything
 * in, is refused rather than left out. With `resourceScopes`, the permissions of
 * a team that can be limited to a kind of resource reach only the ones listed.
 * For a registered client, the consent replaces what the user granted it before
 * in these teams (see `replacesEarlierGrants`); `replacedGrantIds` are the
 * earlier grants that were left without anything and deleted.
 */
export const createGrant = async (input: {
  client: OAuthClient;
  permissionIds: string[];
  resourceScopes?: ConsentResourceScope[];
  teamIds: string[];
  userId: string;
}): Promise<{
  globalPermissionIds: string[];
  grant: OAuthGrant;
  permissionGrantsByTeam: Map<string, PermissionGrant[]>;
  replacedGrantIds: string[];
}> => {
  const permissionIds = [...new Set(input.permissionIds)];
  const teamIds = [...new Set(input.teamIds)];
  if (permissionIds.length === 0) {
    throw new OAuthGrantError("A grant needs at least one permission");
  }

  const refused = permissionIds.filter((permissionId) => !getClientGrantablePermission(permissionId, input.client));
  if (refused.length > 0) {
    throw new OAuthGrantError(`These permissions can't be granted to this client: ${refused.join(", ")}`);
  }

  const teamPermissionIds = permissionIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "team");
  const globalPermissionIds = permissionIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global");
  if ((teamIds.length > 0 && teamPermissionIds.length === 0) || (teamIds.length === 0 && globalPermissionIds.length === 0)) {
    throw new OAuthGrantError("A grant needs at least one team and one permission");
  }

  return db.transaction(async (tx) => {
    let permissionIdsByTeam = new Map<string, string[]>();
    if (teamIds.length > 0) {
      await lockMemberships(tx, input.userId, teamIds);
      permissionIdsByTeam = new Map(
        await Promise.all(
          teamIds.map(async (teamId): Promise<[string, string[]]> => {
            // Empty for a team the user isn't a member of
            const held = new Set(await listMemberTeamPermissionIds(input.userId, teamId, tx));

            return [teamId, teamPermissionIds.filter((permissionId) => held.has(permissionId))];
          })
        )
      );
      const emptyTeamIds = [...permissionIdsByTeam].filter(([, granted]) => granted.length === 0).map(([teamId]) => teamId);
      if (emptyTeamIds.length > 0) {
        throw new OAuthGrantError(`Nothing can be granted in these teams: ${emptyTeamIds.join(", ")}`);
      }
    }

    const resourceScopes = input.resourceScopes ?? [];
    // Also refuses a resource that was deleted, or one the user can no longer see, since the consent
    const invalidResourceScope = await findInvalidConsentResourceScope(input.userId, permissionIdsByTeam, resourceScopes, tx);
    if (invalidResourceScope) {
      throw new OAuthGrantError(invalidResourceScope);
    }
    const permissionGrantsByTeam = new Map(
      [...permissionIdsByTeam].map(([teamId, granted]): [string, PermissionGrant[]] => [
        teamId,
        granted.map((permissionId) => ({ permissionId, resourceScope: consentedResourceScope(teamId, permissionId, resourceScopes) })),
      ])
    );

    let grantedGlobalPermissionIds: string[] = [];
    if (globalPermissionIds.length > 0) {
      const heldGlobal = new Set(await listExplicitGlobalPermissionIds(input.userId, tx));
      grantedGlobalPermissionIds = globalPermissionIds.filter((permissionId) => heldGlobal.has(permissionId));
      if (grantedGlobalPermissionIds.length === 0) {
        throw new OAuthGrantError("Nothing can be granted for the requested global permissions");
      }
    }

    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        clientId: input.client.id,
        principalType: "user",
        userId: input.userId,
      })
      .returning();
    await tx
      .update(oauthClients)
      .set({ authorizedAt: new Date() })
      .where(and(eq(oauthClients.id, input.client.id), isNull(oauthClients.authorizedAt)));
    const teamRows = [...permissionGrantsByTeam].flatMap(([teamId, granted]) =>
      granted.map(({ permissionId, resourceScope }) => ({
        grantedByUserId: input.userId,
        permissionId,
        principalId: grant.id,
        principalType: "oauth_grant" as const,
        resourceScopeAccess: resourceScope.access,
        teamId,
      }))
    );
    if (teamRows.length > 0) {
      await tx.insert(principalPermissions).values(teamRows);
    }
    const resourceRows = [...permissionGrantsByTeam].flatMap(([teamId, granted]) =>
      granted.flatMap(({ permissionId, resourceScope }) =>
        resourceScope.access === "selected"
          ? resourceScope.resourceIds.map((resourceId) => ({
              permissionId,
              principalId: grant.id,
              principalType: "oauth_grant" as const,
              resourceId,
              resourceType: resourceScope.resourceType,
              teamId,
            }))
          : []
      )
    );
    if (resourceRows.length > 0) {
      await tx.insert(principalPermissionResourceScopes).values(resourceRows);
    }
    if (grantedGlobalPermissionIds.length > 0) {
      await tx.insert(principalGlobalPermissions).values(
        grantedGlobalPermissionIds.map((permissionId) => ({
          grantedByUserId: input.userId,
          permissionId,
          principalId: grant.id,
          principalType: "oauth_grant" as const,
        }))
      );
    }

    const replacedGrantIds = replacesEarlierGrants(input.client)
      ? await replaceEarlierGrants(tx, { clientId: input.client.id, grantId: grant.id, teamIds, userId: input.userId })
      : [];

    return { globalPermissionIds: grantedGlobalPermissionIds, grant, permissionGrantsByTeam, replacedGrantIds };
  });
};

/**
 * The grant behind the JWT bearer flow (RFC 7523) for a user in a team. It has
 * no client, so it isn't listed as a connected app, and every exchange reuses
 * it, setting its permissions again to the delegable ones the user holds there
 * as a member, without admin access. Returns `null` when the user holds none.
 *
 * @see https://www.rfc-editor.org/rfc/rfc7523#section-2.1
 */
export const prepareAssertionGrant = async (
  userId: string,
  teamId: string
): Promise<{ created: boolean; grant: OAuthGrant; permissionIds: string[] } | null> =>
  db.transaction(async (tx) => {
    // One exchange at a time per user and team, so concurrent ones neither make a
    // second grant nor collide on the permissions of the first
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`oauth_assertion_grant:${userId}:${teamId}`}, 0))`);
    await lockMemberships(tx, userId, [teamId]);
    const held = new Set(await listMemberTeamPermissionIds(userId, teamId, tx));
    const permissionIds = getDelegablePermissions()
      .map((permission) => permission.id)
      .filter((permissionId) => held.has(permissionId));
    if (permissionIds.length === 0) {
      return null;
    }

    const [existing] = await tx
      .select({ grant: oauthGrants })
      .from(oauthGrants)
      .innerJoin(
        principalPermissions,
        and(
          eq(principalPermissions.principalType, "oauth_grant"),
          eq(principalPermissions.principalId, oauthGrants.id),
          eq(principalPermissions.teamId, teamId)
        )
      )
      .where(and(isNull(oauthGrants.clientId), eq(oauthGrants.userId, userId)))
      .orderBy(asc(oauthGrants.createdAt))
      .limit(1);
    const grant =
      existing?.grant ?? (await tx.insert(oauthGrants).values({ clientId: null, principalType: "user", userId }).returning())[0];

    await tx
      .delete(principalPermissions)
      .where(and(eq(principalPermissions.principalType, "oauth_grant"), eq(principalPermissions.principalId, grant.id)));
    await tx.insert(principalPermissions).values(
      permissionIds.map((permissionId) => ({
        grantedByUserId: userId,
        permissionId,
        principalId: grant.id,
        principalType: "oauth_grant" as const,
        teamId,
      }))
    );

    return { created: !existing, grant, permissionIds };
  });

export const findGrant = async (grantId: string): Promise<OAuthGrant | null> => {
  const [grant] = await db.select().from(oauthGrants).where(eq(oauthGrants.id, grantId)).limit(1);

  return grant ?? null;
};

type GrantResourceRow = { grantId: string; permissionId: string; resourceId: string; resourceType: string; teamId: string };

// The resources stored for grants limited to resources, read only when there is such a grant
const listGrantResourceRows = async (rows: { grantId: string; resourceScopeAccess: "all" | "selected" }[]): Promise<GrantResourceRow[]> => {
  const grantIds = [...new Set(rows.filter((row) => row.resourceScopeAccess === "selected").map((row) => row.grantId))];
  if (grantIds.length === 0) {
    return [];
  }

  return db
    .select({
      grantId: principalPermissionResourceScopes.principalId,
      permissionId: principalPermissionResourceScopes.permissionId,
      resourceId: principalPermissionResourceScopes.resourceId,
      resourceType: principalPermissionResourceScopes.resourceType,
      teamId: principalPermissionResourceScopes.teamId,
    })
    .from(principalPermissionResourceScopes)
    .where(
      and(eq(principalPermissionResourceScopes.principalType, "oauth_grant"), inArray(principalPermissionResourceScopes.principalId, grantIds))
    );
};

/**
 * What a stored permission of a grant reaches, or `null` for one limited to resources whose
 * permission can no longer be limited to any: it then reaches nothing.
 */
const storedResourceScope = (
  row: { grantId: string; permissionId: string; resourceScopeAccess: "all" | "selected"; teamId: string },
  resources: GrantResourceRow[]
): ResourceScope | null => {
  if (row.resourceScopeAccess === "all") {
    return ALL_RESOURCE_SCOPE;
  }

  const resourceType = getRegisteredPermission(row.permissionId)?.resourceScopeType;
  if (!resourceType) {
    return null;
  }

  return {
    resourceIds: resources
      .filter(
        (resource) =>
          resource.grantId === row.grantId &&
          resource.teamId === row.teamId &&
          resource.permissionId === row.permissionId &&
          resource.resourceType === resourceType
      )
      .map((resource) => resource.resourceId)
      .toSorted(),
    resourceType,
    access: "selected",
  };
};

/**
 * What each stored permission of grants reaches, as `effectivePermissionGrants` gives it for a
 * grant's permissions in one team. Takes every stored row of the grants, also of a permission
 * their client may no longer be granted: what the grant was limited to with it still counts.
 */
const effectiveGrantRows = <Row extends { grantId: string; permissionId: string; resourceScopeAccess: "all" | "selected"; teamId: string }>(
  rows: Row[],
  resources: GrantResourceRow[]
): (Row & { resourceScope: ResourceScope })[] => {
  const stored = rows.flatMap((row) => {
    const resourceScope = storedResourceScope(row, resources);

    return resourceScope ? [{ ...row, resourceScope }] : [];
  });

  const effective = new Map(
    [...Map.groupBy(stored, (row) => JSON.stringify([row.grantId, row.teamId])).values()].flatMap((grantRows) => {
      const grants = effectivePermissionGrants(grantRows);

      return grantRows.map((row, index) => [row, grants[index].resourceScope] as const);
    })
  );

  // In the order the rows came in
  return stored.map((row) => ({ ...row, resourceScope: effective.get(row) ?? row.resourceScope }));
};

/**
 * The team permissions a grant holds per team that its client may still be
 * granted, each with the resources it reaches, as `listGrantGlobalPermissionIds`
 * decides for global permissions. A JWT bearer grant has no client and keeps what
 * any app can be granted. A team the grant holds nothing in is left out.
 */
export const listGrantPermissionGrants = async (grantId: string): Promise<Map<string, PermissionGrant[]>> => {
  const rows = await db
    .select({
      allowedPermissions: oauthClients.allowedPermissions,
      grantId: principalPermissions.principalId,
      kind: oauthClients.kind,
      permissionId: principalPermissions.permissionId,
      resourceScopeAccess: principalPermissions.resourceScopeAccess,
      teamId: principalPermissions.teamId,
    })
    .from(principalPermissions)
    .innerJoin(oauthGrants, eq(oauthGrants.id, principalPermissions.principalId))
    .leftJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(and(eq(principalPermissions.principalType, "oauth_grant"), eq(principalPermissions.principalId, grantId)));
  const permissionGrants = effectiveGrantRows(rows, await listGrantResourceRows(rows)).filter(
    (row) =>
      getClientGrantablePermission(row.permissionId, { allowedPermissions: row.allowedPermissions, kind: row.kind ?? "dynamic" })
        ?.scope === "team"
  );

  return new Map(
    [...Map.groupBy(permissionGrants, (grant) => grant.teamId)].map(([teamId, teamGrants]) => [
      teamId,
      teamGrants.map(({ permissionId, resourceScope }) => ({ permissionId, resourceScope })),
    ])
  );
};

/** What a grant's permissions reach together, as the grants an app was given show as one. */
const mergeResourceScopes = (resourceScopes: ResourceScope[]): ResourceScope => {
  const [first] = resourceScopes;
  if (!first || first.access === "all" || resourceScopes.some((resourceScope) => resourceScope.access === "all")) {
    return ALL_RESOURCE_SCOPE;
  }

  return {
    resourceIds: [...new Set(resourceScopes.flatMap((resourceScope) => (resourceScope.access === "selected" ? resourceScope.resourceIds : [])))].toSorted(),
    resourceType: first.resourceType,
    access: "selected",
  };
};

/**
 * The global permissions a grant holds that its client may still be granted: a
 * client that no longer lists a permission in its `allowedPermissions` takes it
 * from the grants it was already given, and so does a permission that is no longer
 * delegable, except for a first-party client that lists it.
 */
export const listGrantGlobalPermissionIds = async (grantId: string): Promise<string[]> => {
  const rows = await db
    .select({
      allowedPermissions: oauthClients.allowedPermissions,
      kind: oauthClients.kind,
      permissionId: principalGlobalPermissions.permissionId,
    })
    .from(principalGlobalPermissions)
    .innerJoin(oauthGrants, eq(oauthGrants.id, principalGlobalPermissions.principalId))
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(and(eq(principalGlobalPermissions.principalType, "oauth_grant"), eq(principalGlobalPermissions.principalId, grantId)));

  return rows
    .filter((row) => getClientGrantablePermission(row.permissionId, row)?.scope === "global")
    .map((row) => row.permissionId);
};

export type ConnectedApp = {
  client: OAuthClient;
  connectedAt: Date;
  globalPermissionIds: string[];
  lastUsedAt: Date | null;
  teams: { id: string; name: string; permissionGrants: PermissionGrant[] }[];
};

/**
 * The apps a user connected, most recently connected first. Connecting a
 * first-party app, or an app named by its metadata document, again makes
 * another grant, as each device it is installed on has its own; a registered
 * app's new grant replaces its earlier ones in the same teams. An app's grants
 * show as one app, holding what they hold together, connected when the first
 * was made and last used when any was.
 */
export const listConnectedApps = async (userId: string): Promise<ConnectedApp[]> => {
  const grants = await db
    .select({ client: oauthClients, createdAt: oauthGrants.createdAt, id: oauthGrants.id, lastUsedAt: oauthGrants.lastUsedAt })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(eq(oauthGrants.userId, userId))
    .orderBy(desc(oauthGrants.createdAt));
  if (grants.length === 0) {
    return [];
  }

  const allGrantIds = grants.map((grant) => grant.id);
  const [rows, globalRows] = await Promise.all([
    db
      .select({
        grantId: principalPermissions.principalId,
        permissionId: principalPermissions.permissionId,
        resourceScopeAccess: principalPermissions.resourceScopeAccess,
        teamId: teams.id,
        teamName: teams.name,
      })
      .from(principalPermissions)
      .innerJoin(teams, eq(teams.id, principalPermissions.teamId))
      .where(and(eq(principalPermissions.principalType, "oauth_grant"), inArray(principalPermissions.principalId, allGrantIds)))
      .orderBy(teams.name, principalPermissions.permissionId),
    db
      .select({
        grantId: principalGlobalPermissions.principalId,
        permissionId: principalGlobalPermissions.permissionId,
      })
      .from(principalGlobalPermissions)
      .where(and(eq(principalGlobalPermissions.principalType, "oauth_grant"), inArray(principalGlobalPermissions.principalId, allGrantIds)))
      .orderBy(principalGlobalPermissions.permissionId),
  ]);

  // Per grant first, then the grants of a client are merged below
  const effectiveRows = effectiveGrantRows(rows, await listGrantResourceRows(rows));

  return [...Map.groupBy(grants, (grant) => grant.client.id).values()].map((clientGrants) => {
    const grantIds = new Set(clientGrants.map((grant) => grant.id));
    const { client } = clientGrants[0];
    // Only what the grants can still use, as `listGrantPermissionGrants` and `listGrantGlobalPermissionIds` decide
    const clientRows = effectiveRows.filter(
      (row) => grantIds.has(row.grantId) && getClientGrantablePermission(row.permissionId, client)?.scope === "team"
    );
    const clientGlobalRows = globalRows.filter(
      (row) => grantIds.has(row.grantId) && getClientGrantablePermission(row.permissionId, client)?.scope === "global"
    );

    return {
      client,
      connectedAt: clientGrants.at(-1)!.createdAt,
      globalPermissionIds: [...new Set(clientGlobalRows.map((row) => row.permissionId))],
      lastUsedAt: clientGrants.flatMap((grant) => grant.lastUsedAt ?? []).toSorted((a, b) => b.getTime() - a.getTime())[0] ?? null,
      teams: [...Map.groupBy(clientRows, (row) => row.teamId)].map(([teamId, teamRows]) => ({
        id: teamId,
        name: teamRows[0].teamName,
        permissionGrants: [...Map.groupBy(teamRows, (row) => row.permissionId)].map(([permissionId, permissionRows]) => ({
          permissionId,
          resourceScope: mergeResourceScopes(permissionRows.map((row) => row.resourceScope)),
        })),
      })),
    };
  });
};

export const recordGrantUse = async (grant: OAuthGrant): Promise<void> => {
  if (grant.lastUsedAt && Date.now() - grant.lastUsedAt.getTime() < LAST_USED_INTERVAL_MS) {
    return;
  }

  await db.update(oauthGrants).set({ lastUsedAt: new Date() }).where(eq(oauthGrants.id, grant.id));
};

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Deletes the grants and their permissions, which have no foreign key to the
// grant; their tokens and codes go with them. Returns the deleted grants' IDs.
const deleteGrantsWhere = async (condition: SQL, executor: typeof db | Transaction = db): Promise<string[]> => executor.transaction(async (tx) => {
  const grantIds = (await tx.select({ id: oauthGrants.id }).from(oauthGrants).where(condition)).map(({ id }) => id);
  if (grantIds.length === 0) {
    return [];
  }

  await tx
    .delete(principalPermissions)
    .where(and(eq(principalPermissions.principalType, "oauth_grant"), inArray(principalPermissions.principalId, grantIds)));
  await tx
    .delete(principalGlobalPermissions)
    .where(and(eq(principalGlobalPermissions.principalType, "oauth_grant"), inArray(principalGlobalPermissions.principalId, grantIds)));
  await tx.delete(oauthGrants).where(inArray(oauthGrants.id, grantIds));

  return grantIds;
});

/** Deletes a grant, so its tokens stop working. Returns `false` when there was no such grant. */
export const deleteGrant = async (grantId: string): Promise<boolean> =>
  (await deleteGrantsWhere(eq(oauthGrants.id, grantId))).length > 0;

/**
 * Disconnects one of the user's apps: every grant they gave it is deleted.
 * Returns the deleted grants' IDs, none when the user hasn't connected the app.
 */
export const disconnectApp = async (userId: string, clientId: string): Promise<string[]> =>
  deleteGrantsWhere(and(eq(oauthGrants.userId, userId), eq(oauthGrants.clientId, clientId))!);

/**
 * Deletes every grant a user gave, so no app keeps access: for when their
 * password is reset by someone who may not be who connected the apps.
 */
export const deleteUserGrants = async (userId: string, executor?: Transaction): Promise<string[]> =>
  deleteGrantsWhere(eq(oauthGrants.userId, userId), executor);

export type GrantWriter = Pick<typeof db, "delete" | "select">;

/**
 * Removes a team from grants: from one user's grants when they leave the team,
 * or from every grant when the team is deleted. Joining the team again doesn't
 * bring it back, and a grant left without teams is deleted.
 */
export const removeTeamFromGrants = async (
  teamId: string,
  { executor = db, userId }: { executor?: GrantWriter; userId?: string } = {}
): Promise<void> => {
  const removed = await executor
    .delete(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, "oauth_grant"),
        eq(principalPermissions.teamId, teamId),
        userId
          ? inArray(
              principalPermissions.principalId,
              executor.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.userId, userId))
            )
          : undefined
      )
    )
    .returning({ grantId: principalPermissions.principalId });
  const grantIds = [...new Set(removed.map(({ grantId }) => grantId))];
  if (grantIds.length === 0) {
    return;
  }

  await executor
    .delete(oauthGrants)
    .where(
      and(
        inArray(oauthGrants.id, grantIds),
        notExists(
          executor
            .select({ permissionId: principalPermissions.permissionId })
            .from(principalPermissions)
            .where(
              and(
                eq(principalPermissions.principalType, "oauth_grant"),
                eq(principalPermissions.principalId, oauthGrants.id)
              )
            )
        ),
        notExists(
          executor
            .select({ permissionId: principalGlobalPermissions.permissionId })
            .from(principalGlobalPermissions)
            .where(
              and(
                eq(principalGlobalPermissions.principalType, "oauth_grant"),
                eq(principalGlobalPermissions.principalId, oauthGrants.id)
              )
            )
        )
      )
    );
};
