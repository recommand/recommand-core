import { listGrantPermissionIds } from "@core/data/oauth-grants";
import { principalPermissions } from "@core/db/schema";
import { getDelegablePermission, getRegisteredPermission } from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, eq, inArray } from "drizzle-orm";
import type { PermissionReader } from "./permissions";
import {
  hasPermission,
  InvalidPermissionScopeError,
  listMemberTeamPermissionIds,
  listOwnerTeamPermissionIds,
  NotAuthorizedError,
  PermissionNotRegisteredError,
} from "./permissions";

export type ActorPrincipal =
  | { type: "user"; userId: string }
  | { apiKeyId: string; ownerIsAdmin: boolean; ownerUserId: string; teamId: string; type: "api_key" }
  // `permissionIds`: what the grant holds in the team, when the request already loaded it
  | { grantId: string; permissionIds?: string[]; type: "oauth_grant"; userId: string };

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
      : await hasStoredPrincipalPermission("oauth_grant", principal.grantId, permissionId, teamId);
    if (!granted) {
      return false;
    }

    // Unlike an API key, never through the admin bypass: an OAuth token carries
    // at most what its user holds as a member of the team
    return (await listMemberTeamPermissionIds(principal.userId, teamId)).includes(permissionId);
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

  const [granted, held] = await Promise.all([
    principal.permissionIds ?? listGrantPermissionIds(principal.grantId).then((byTeam) => byTeam.get(teamId) ?? []),
    listMemberTeamPermissionIds(principal.userId, teamId),
  ]);

  return granted.filter((permissionId) => !!getDelegablePermission(permissionId) && held.includes(permissionId));
};

export type PrincipalType = "api_key" | "oauth_grant";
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

export const hasStoredPrincipalPermission = async (
  principalType: PrincipalType,
  principalId: string,
  permissionId: string,
  teamId?: string
): Promise<boolean> => {
  const [row] = await db
    .select({ permissionId: principalPermissions.permissionId })
    .from(principalPermissions)
    .where(
      and(
        eq(principalPermissions.principalType, principalType),
        eq(principalPermissions.principalId, principalId),
        eq(principalPermissions.permissionId, permissionId),
        teamId ? eq(principalPermissions.teamId, teamId) : undefined
      )
    )
    .limit(1);

  return Boolean(row);
};

export type PermissionWriter = Pick<typeof db, "delete" | "insert" | "select">;

/**
 * Replaces the permissions of a key in its team. Without `permissionIds`, the key gets every permission
 * its owner holds, and no more than the key acting for them. Returns the permissions the key now holds.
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
    const ownerIds = await listOwnerTeamPermissionIds(input.ownerUserId, input.teamId, tx);
    const actorKeyIds = input.actorApiKeyId
      ? new Set(await listPrincipalPermissionIds("api_key", input.actorApiKeyId, tx))
      : null;
    const uniqueIds = [...new Set(input.permissionIds ?? ownerIds.filter((id) => !actorKeyIds || actorKeyIds.has(id)))];

    uniqueIds.forEach((permissionId) => {
      const permission = getRegisteredPermission(permissionId);
      if (!permission) {
        throw new PermissionNotRegisteredError(permissionId);
      }

      if (permission.scope !== "team") {
        throw new InvalidPermissionScopeError(
          permissionId,
          "team",
          permission.scope ?? "team"
        );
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

    if (uniqueIds.length === 0) {
      return [];
    }

    await tx.insert(principalPermissions).values(
      uniqueIds.map((permissionId) => ({
        grantedByUserId: input.actorUserId,
        permissionId,
        principalId: input.principalId,
        principalType: input.principalType,
        teamId: input.teamId,
      }))
    );

    return uniqueIds;
  };

  return executor ? write(executor) : db.transaction(write);
};
