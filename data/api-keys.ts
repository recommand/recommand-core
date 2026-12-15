import { apiKeys, principalPermissions, teams, users } from "@core/db/schema";
import { db } from "@recommand/db";
import { and, count, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import bcrypt from "bcrypt";
import { addSeconds } from "date-fns";
import { sign } from "@core/lib/jwt";
import type { Permission } from "@core/lib/permissions";
import { getRegisteredPermission } from "@core/lib/permissions";
import { ulid } from "ulid";
import { listOwnerTeamPermissionIds } from "./permissions";
import type { PermissionWriter } from "./principal-permissions";
import {
  listPrincipalPermissionIds,
  listPrincipalPermissionsForIds,
  setPrincipalPermissions,
} from "./principal-permissions";

export type ApiKey = typeof apiKeys.$inferSelect;

// How stale a key's `lastUsedAt` may get, so most requests don't write it
const LAST_USED_INTERVAL_MS = 5 * 60 * 1_000;

/** Notes that a key was just used. Writes at most once every few minutes per key, and never throws. */
export const recordApiKeyUse = async (apiKey: Pick<ApiKey, "id" | "lastUsedAt">): Promise<void> => {
    if (apiKey.lastUsedAt && Date.now() - apiKey.lastUsedAt.getTime() < LAST_USED_INTERVAL_MS) {
        return;
    }
    try {
        await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, apiKey.id));
    } catch (error) {
        console.error(`Failed to record the use of API key ${apiKey.id}`, error);
    }
};
export type ApiKeyWithPermissions = ApiKey & { permissionIds: string[] };

/** How many of the user's API keys in the team have not expired. */
export async function countActiveApiKeys(userId: string, teamId: string): Promise<number> {
    const [row] = await db
        .select({ count: count() })
        .from(apiKeys)
        .where(
            and(
                eq(apiKeys.userId, userId),
                eq(apiKeys.teamId, teamId),
                or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
            )
        );
    return row?.count ?? 0;
}

export async function getApiKeys(userId: string, teamId: string): Promise<ApiKeyWithPermissions[]> {
    const rows = await db
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.userId, userId), eq(apiKeys.teamId, teamId)));
    const permissionsByKey = await listPrincipalPermissionsForIds(
        "api_key",
        rows.map((row) => row.id),
        teamId
    );

    return rows.map((row) => ({
        ...row,
        permissionIds: permissionsByKey.get(row.id) ?? [],
    }));
}

export async function getApiKey(apiKeyId: string) {
    const res = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.id, apiKeyId));
    if (res.length === 0) {
        return null;
    }
    return res[0];
}

export type ApiKeyCreationStatus =
    | { permitted: true }
    | { permitted: false; reason: "client_assertion_enabled" | "team_not_found" };

export async function getApiKeyCreationStatus(teamId: string): Promise<ApiKeyCreationStatus> {
    const team = await db.select({ clientAssertionJwks: teams.clientAssertionJwks }).from(teams).where(eq(teams.id, teamId));
    if (team.length === 0) {
        return { permitted: false, reason: "team_not_found" };
    }
    if (team[0].clientAssertionJwks) {
        return { permitted: false, reason: "client_assertion_enabled" };
    }
    return { permitted: true };
}

export async function isApiKeyCreationPermitted(teamId: string) {
    const status = await getApiKeyCreationStatus(teamId);
    return status.permitted;
}

const attachApiKeyPermissions = async (input: {
    actorApiKeyId?: string;
    apiKeyId: string;
    permissionIds?: string[];
    teamId: string;
    userId: string;
}, executor: PermissionWriter) => setPrincipalPermissions({
    actorApiKeyId: input.actorApiKeyId,
    actorUserId: input.userId,
    ownerUserId: input.userId,
    permissionIds: input.permissionIds,
    principalId: input.apiKeyId,
    principalType: "api_key",
    teamId: input.teamId,
}, executor);

export const setApiKeyPermissions = async (input: {
    actorApiKeyId?: string;
    actorUserId: string;
    apiKeyId: string;
    permissionIds: string[];
    teamId: string;
}) => db.transaction(async (tx) => {
    // Locking the key makes simultaneous changes, and a deletion, wait for each other
    const [apiKey] = await tx.select().from(apiKeys).where(eq(apiKeys.id, input.apiKeyId)).for("update");
    // Only the key's owner can change it, as only they can list and delete it
    if (!apiKey || apiKey.teamId !== input.teamId || apiKey.userId !== input.actorUserId) {
        return null;
    }

    const previousPermissionIds = await listPrincipalPermissionIds("api_key", apiKey.id, tx);
    const permissionIds = await setPrincipalPermissions({
        actorApiKeyId: input.actorApiKeyId,
        actorUserId: input.actorUserId,
        ownerUserId: apiKey.userId,
        permissionIds: input.permissionIds,
        principalId: apiKey.id,
        principalType: "api_key",
        teamId: input.teamId,
    }, tx);

    return { ...apiKey, permissionIds, previousPermissionIds };
});

/** The team permissions a user can put on their own key: what they hold, and no more than the key they act with. */
export const getAvailableApiKeyPermissions = async (userId: string, teamId: string, actorApiKeyId?: string): Promise<Permission[]> => {
    const ownerIds = await listOwnerTeamPermissionIds(userId, teamId);
    const actorKeyIds = actorApiKeyId ? new Set(await listPrincipalPermissionIds("api_key", actorApiKeyId)) : null;

    return ownerIds
        .filter((id) => !actorKeyIds || actorKeyIds.has(id))
        .map((id) => getRegisteredPermission(id))
        .filter((permission): permission is Permission => permission?.scope === "team")
        .toSorted((a, b) => a.id.localeCompare(b.id));
};

/**
 * Deletes the permissions of expired keys, which can't use them any more. The keys stay, so their audit
 * entries keep pointing at them. Returns how many keys had permissions.
 */
export const deleteExpiredApiKeyPermissions = async () => {
    const deleted = await db
        .delete(principalPermissions)
        .where(and(
            eq(principalPermissions.principalType, "api_key"),
            inArray(principalPermissions.principalId, db.select({ id: apiKeys.id }).from(apiKeys).where(lte(apiKeys.expiresAt, new Date())))
        ))
        .returning({ principalId: principalPermissions.principalId });

    return new Set(deleted.map((row) => row.principalId)).size;
};

export const getApiKeyPermissionIds = async (apiKeyId: string) => listPrincipalPermissionIds("api_key", apiKeyId);

export async function createApiKey({
    user,
    teamId,
    name,
    type,
    expiresInSeconds,
    permissionIds,
    actorApiKeyId,
}: {
    user: { id: string; isAdmin: boolean },
    teamId: string,
    name: string,
    type: "basic" | "jwt",
    expiresInSeconds?: number,
    permissionIds?: string[],
    actorApiKeyId?: string,
}) {

    // First check if client assertion is enabled for the team, then we won't allow creating API keys
    const isEnabled = await isApiKeyCreationPermitted(teamId);
    if (!isEnabled) {
        throw new Error("Client assertion is enabled for this team. API key creation is disabled.");
    }

    if (type === "jwt") {
        return await createJwtApiKey({
          user,
          teamId,
          expiresInSeconds,
          name,
          permissionIds,
          actorApiKeyId,
        });
    } else {
        const expiresAt = expiresInSeconds ? addSeconds(new Date(), expiresInSeconds) : null;

        return await createBasicApiKey(user.id, teamId, name, expiresAt, permissionIds, actorApiKeyId);
    }
}

export async function createBasicApiKey(
    userId: string,
    teamId: string,
    name: string,
    expiresAt: Date | null = null,
    permissionIds?: string[],
    actorApiKeyId?: string
) {
    const secret = crypto.randomUUID();
    const readableSecret = "secret_" + secret.replace(/-/g, "");
    const secretHash = await bcrypt.hash(readableSecret, 10);

    return db.transaction(async (tx) => {
        const res = await tx
            .insert(apiKeys)
            .values({ expiresAt, name, secretHash, teamId, type: "basic", userId })
            .returning();

        const attached = await attachApiKeyPermissions({
            actorApiKeyId,
            apiKeyId: res[0].id,
            permissionIds,
            teamId,
            userId,
        }, tx);

        return {
            ...res[0],
            secret: readableSecret,
            permissionIds: attached,
        };
    });
    
}

export async function createJwtApiKey({user, teamId, expiresInSeconds, expirationDate, name, permissionIds, actorApiKeyId}: {
    user: { id: string; isAdmin: boolean },
    teamId: string,
    expiresInSeconds?: number,
    expirationDate?: Date,
    name: string,
    permissionIds?: string[],
    actorApiKeyId?: string,
}) {
    if(!expiresInSeconds && !expirationDate){
        throw new Error("expiresInSeconds or expirationDate must be provided to createJwtApiKey");
    }

    const expires = expirationDate ?? addSeconds(new Date(), expiresInSeconds!);
    const id = "key_" + ulid();
    const jwt = await sign({
        sub: user.id,
        jti: id,
        isAdmin: user.isAdmin,
        teamId,
    }, expires);

    return db.transaction(async (tx) => {
        const res = await tx
            .insert(apiKeys)
            .values({ id, userId: user.id, teamId, name, type: "jwt", secretHash: "", expiresAt: expires })
            .returning();
        const attached = await attachApiKeyPermissions({
            actorApiKeyId,
            apiKeyId: res[0].id,
            permissionIds,
            teamId,
            userId: user.id,
        }, tx);

        return {
            ...res[0],
            jwt,
            permissionIds: attached,
        };
    });
}

export async function checkApiKey(apiKeyId: string, secret: string) {
    const res = await db
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.type, "basic")))
        .innerJoin(users, eq(apiKeys.userId, users.id));

    if (res.length === 0) {
        return null;
    }

    const apiKey = res[0];

    if(!apiKey.api_keys.secretHash){
        return null;
    }

    // Check if the secret is correct
    const isSecretCorrect = await bcrypt.compare(secret, apiKey.api_keys.secretHash);
    if (!isSecretCorrect) {
        return null;
    }

    return {
        user: apiKey.users,
        apiKey: apiKey.api_keys,
    };
}

export const deleteApiKey = async (userId: string, teamId: string, apiKeyId: string) => db.transaction(async (tx) => {
    const deleted = await tx
        .delete(apiKeys)
        .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.userId, userId), eq(apiKeys.teamId, teamId)))
        .returning({ id: apiKeys.id });
    if (deleted.length > 0) {
        await tx
            .delete(principalPermissions)
            .where(and(eq(principalPermissions.principalType, "api_key"), eq(principalPermissions.principalId, apiKeyId)));
    }

    return deleted;
});
