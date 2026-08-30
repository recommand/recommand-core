import { listGrantGlobalPermissionIds, listGrantPermissionIds } from "@core/data/oauth-grants";
import { principalGlobalPermissions, principalPermissions } from "@core/db/schema";
import { getDelegablePermission, getRegisteredPermission, getRegisteredPermissionsByScope } from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, eq, inArray } from "drizzle-orm";
import type { PermissionReader } from "./permissions";
import { serviceHasPermission } from "./service-principals";
import {
  getGrantablePermissions,
  hasGlobalPermission,
  hasPermission,
  InvalidPermissionScopeError,
  listExplicitGlobalPermissionIds,
  listMemberTeamPermissionIds,
  listOwnerGlobalPermissionIds,
  listOwnerTeamPermissionIds,
  NotAuthorizedError,
  PermissionNotRegisteredError,
} from "./permissions";

export type ActorPrincipal =
  | { type: "user"; userId: string }
  | { apiKeyId: string; ownerIsAdmin: boolean; ownerUserId: string; teamId: string; type: "api_key" }
  // `permissionIds`: what the grant holds in the team, when the request already loaded it
  | { globalPermissionIds?: string[]; grantId: string; permissionIds?: string[]; type: "oauth_grant"; userId: string }
  | { installationId: string; type: "installation" }
  | { serviceId: string; type: "service" };

export const hasPrincipalPermission = async (
  principal: ActorPrincipal,
  teamId: string,
  permissionId: string
): Promise<boolean> => {
  if (principal.type === "user") {
    return hasPermission(principal.userId, teamId, permissionId);
  }

  if (principal.type === "api_key") {
    // A key acts in its own team; only an admin's key reaches other teams
    if (getRegisteredPermission(permissionId)?.scope !== "team" || (principal.teamId !== teamId && !principal.ownerIsAdmin)) {
      return false;
    }

    const granted = await hasStoredPrincipalPermission(
      "api_key",
      principal.apiKeyId,
      permissionId
    );
    if (!granted) {
      return false;
    }

    return hasPermission(principal.ownerUserId, teamId, permissionId);
  }

  if (principal.type === "oauth_grant") {
    // Also refuses a permission whose delegation changed after the consent
    if (!getDelegablePermission(permissionId)) {
      return false;
    }

    const granted = principal.permissionIds
      ? principal.permissionIds.includes(permissionId)
      : ((await listGrantPermissionIds(principal.grantId)).get(teamId) ?? []).includes(permissionId);
    if (!granted) {
      return false;
    }

    // Unlike an API key, never through the admin bypass: an OAuth token carries
    // at most what its user holds as a member of the team
    return (await listMemberTeamPermissionIds(principal.userId, teamId)).includes(permissionId);
  }

  if (principal.type === "installation") {
    return (await listInstallationPermissionIds(principal.installationId, teamId)).includes(permissionId);
  }

  if (principal.type === "service") {
    return getRegisteredPermission(permissionId)?.scope === "team" && serviceHasPermission();
  }

  throw new Error("Invalid principal type");
};

/**
 * The team permissions a principal holds in a team, as `hasPrincipalPermission`
 * decides them one at a time, for a caller that checks several at once.
 */
export const listPrincipalTeamPermissionIds = async (principal: ActorPrincipal, teamId: string): Promise<string[]> => {
  if (principal.type === "user") {
    return listOwnerTeamPermissionIds(principal.userId, teamId);
  }

  if (principal.type === "api_key") {
    // A key acts in its own team; only an admin's key reaches other teams
    if (principal.teamId !== teamId && !principal.ownerIsAdmin) {
      return [];
    }

    const [stored, owned] = await Promise.all([
      // Stored in the key's own team, wherever it acts
      listPrincipalPermissionIds("api_key", principal.apiKeyId),
      listOwnerTeamPermissionIds(principal.ownerUserId, teamId),
    ]);

    return stored.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "team" && owned.includes(permissionId));
  }

  if (principal.type === "installation") {
    return listInstallationPermissionIds(principal.installationId, teamId);
  }

  if (principal.type === "service") {
    return serviceHasPermission() ? getRegisteredPermissionsByScope("team").map((permission) => permission.id) : [];
  }

  const [granted, held] = await Promise.all([
    principal.permissionIds ?? listGrantPermissionIds(principal.grantId).then((byTeam) => byTeam.get(teamId) ?? []),
    listMemberTeamPermissionIds(principal.userId, teamId),
  ]);

  return granted.filter((permissionId) => !!getDelegablePermission(permissionId) && held.includes(permissionId));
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

  // A service or an installation only acts in a team
  if (principal.type === "service" || principal.type === "installation" || getRegisteredPermission(permissionId)?.scope !== "global") {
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

export type PrincipalType = "api_key" | "installation" | "oauth_grant";
export type PrincipalPermission = typeof principalPermissions.$inferSelect;

// A key's permissions are stored in its own team and apply wherever the key may
// act: its own team, or, for an admin's key, any team
export const listPrincipalPermissionIds = async (
  principalType: PrincipalType,
  principalId: string,
  reader: PermissionReader = db
): Promise<string[]> => {
  const rows = await reader
    .select({ permissionId: principalPermissions.permissionId })
    .from(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, principalType),
        eq(principalPermissions.principalId, principalId)
      )
    );

  return rows.map((row) => row.permissionId);
};

// A stored id no package registers any more, such as one the migration copied
// from the owner, is no permission, so it isn't listed
const isGlobalPermission = (permissionId: string) => getRegisteredPermission(permissionId)?.scope === "global";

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
        eq(principalGlobalPermissions.principalId, principalId)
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
        inArray(principalGlobalPermissions.principalId, principalIds)
      )
    );

  return new Map(
    principalIds.map((id) => [
      id,
      rows.filter((row) => row.principalId === id).map((row) => row.permissionId).filter(isGlobalPermission),
    ])
  );
};

export const listPrincipalPermissionsForIds = async (
  principalType: PrincipalType,
  principalIds: string[],
  teamId: string
): Promise<Map<string, string[]>> => {
  if (principalIds.length === 0) {
    return new Map();
  }

  const rows = await db
    .select({
      permissionId: principalPermissions.permissionId,
      principalId: principalPermissions.principalId,
    })
    .from(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, principalType),
        eq(principalPermissions.teamId, teamId),
        inArray(principalPermissions.principalId, principalIds)
      )
    );

  return new Map(
    principalIds.map((id) => [
      id,
      rows.filter((row) => row.principalId === id).map((row) => row.permissionId),
    ])
  );
};

/** The team permissions an installation holds in a team. */
const listInstallationPermissionIds = async (installationId: string, teamId: string) =>
  ((await listPrincipalPermissionsForIds("installation", [installationId], teamId)).get(installationId) ?? []).filter(
    (permissionId) => getRegisteredPermission(permissionId)?.scope === "team"
  );

export const hasStoredPrincipalPermission = async (
  principalType: PrincipalType,
  principalId: string,
  permissionId: string
): Promise<boolean> => {
  const [row] = await db
    .select({ permissionId: principalPermissions.permissionId })
    .from(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, principalType),
        eq(principalPermissions.principalId, principalId),
        eq(principalPermissions.permissionId, permissionId)
      )
    )
    .limit(1);

  return Boolean(row);
};

export type PermissionWriter = Pick<typeof db, "delete" | "insert" | "select">;

/**
 * Replaces the permissions of a key: its team permissions in its team, and its global permissions.
 * Without `permissionIds`, the key gets every team permission its owner holds, and no more than the
 * key acting for them, but no global permission. Returns the permissions the key now holds.
 */
export const setPrincipalPermissions = async (input: {
  actorApiKeyId?: string;
  actorUserId: string;
  ownerUserId: string;
  permissionIds?: string[];
  principalId: string;
  principalType: PrincipalType;
  teamId: string;
}, executor?: PermissionWriter): Promise<string[]> => {
  const write = async (tx: PermissionWriter) => {
    const ownerTeamIds = await listOwnerTeamPermissionIds(input.ownerUserId, input.teamId, tx);
    const ownerIds = [...ownerTeamIds, ...(await listOwnerGlobalPermissionIds(input.ownerUserId, tx))];
    const actorKeyIds = input.actorApiKeyId
      ? new Set([
        ...(await listPrincipalPermissionIds("api_key", input.actorApiKeyId, tx)),
        ...(await listPrincipalGlobalPermissionIds("api_key", input.actorApiKeyId, tx)),
      ])
      : null;
    // A global permission reaches beyond the team, so a key only gets one that is asked for
    const uniqueIds = [...new Set(input.permissionIds ?? ownerTeamIds.filter((id) => !actorKeyIds || actorKeyIds.has(id)))];

    uniqueIds.forEach((permissionId) => {
      const permission = getRegisteredPermission(permissionId);
      if (!permission) {
        throw new PermissionNotRegisteredError(permissionId);
      }

      if (actorKeyIds && !actorKeyIds.has(permissionId)) {
        throw new NotAuthorizedError("API keys cannot grant permissions they do not have");
      }

      if (!ownerIds.includes(permissionId)) {
        throw new NotAuthorizedError(
          "API keys can only have a subset of the creating user's permissions"
        );
      }
    });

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

    const globalIds = uniqueIds.filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global");
    const teamIds = uniqueIds.filter((permissionId) => !globalIds.includes(permissionId));
    if (teamIds.length > 0) {
      await tx.insert(principalPermissions).values(
        teamIds.map((permissionId) => ({
          grantedByUserId: input.actorUserId,
          permissionId,
          principalId: input.principalId,
          principalType: input.principalType,
          teamId: input.teamId,
        }))
      );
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

    return uniqueIds;
  };

  return executor ? write(executor) : db.transaction(write);
};

/**
 * Replaces the team permissions of an installation. It has no owner whose permissions limit it, so
 * the actor has to be able to grant each of them.
 */
export const setInstallationPrincipalPermissions = async (input: {
  actorUserId: string;
  installationId: string;
  permissionIds: string[];
  teamId: string;
}, executor?: PermissionWriter): Promise<string[]> => {
  const uniqueIds = [...new Set(input.permissionIds)];
  const grantableIds = new Set((await getGrantablePermissions(input.actorUserId, input.teamId)).map((permission) => permission.id));

  uniqueIds.forEach((permissionId) => {
    const permission = getRegisteredPermission(permissionId);
    if (!permission) {
      throw new PermissionNotRegisteredError(permissionId);
    }

    if (permission.scope !== "team") {
      throw new InvalidPermissionScopeError(permissionId, "team", permission.scope ?? "team");
    }

    if (!grantableIds.has(permissionId)) {
      throw new NotAuthorizedError("You don't have permission to grant this permission");
    }
  });

  const write = async (tx: PermissionWriter) => {
    await tx
      .delete(principalPermissions)
      .where(
        and(
          eq(principalPermissions.principalType, "installation"),
          eq(principalPermissions.principalId, input.installationId),
          eq(principalPermissions.teamId, input.teamId)
        )
      );
    if (uniqueIds.length > 0) {
      await tx.insert(principalPermissions).values(
        uniqueIds.map((permissionId) => ({
          grantedByUserId: input.actorUserId,
          permissionId,
          principalId: input.installationId,
          principalType: "installation" as const,
          teamId: input.teamId,
        }))
      );
    }

    return uniqueIds;
  };

  return executor ? write(executor) : db.transaction(write);
};
