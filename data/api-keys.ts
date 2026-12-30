import { apiKeys, principalGlobalPermissions, principalPermissions, teams, users } from "@core/db/schema";
import { db } from "@recommand/db";
import { and, eq, getTableColumns, inArray, lte } from "drizzle-orm";
import bcrypt from "bcrypt";
import { addSeconds } from "date-fns";
import { sign } from "@core/lib/jwt";
import { isClientAssertionKey } from "@core/lib/oauth/client-assertion-key";
import type { CredentialResourceScope, Permission } from "@core/lib/permissions";
import { credentialResourceScopes, getRegisteredPermission, resourceScopeContains } from "@core/lib/permissions";
import { ulid } from "ulid";
import type { PermissionReader } from "./permissions";
import { listOwnerGlobalPermissionIds, listOwnerTeamPermissionIds, NotAuthorizedError } from "./permissions";
import type { PermissionWriter } from "./principal-permissions";
import {
  listPrincipalGlobalPermissionIds,
  listPrincipalGlobalPermissionsForIds,
  listPrincipalPermissionGrants,
  listPrincipalPermissionGrantsForIds,
  setPrincipalPermissions,
} from "./principal-permissions";

export type ApiKey = typeof apiKeys.$inferSelect;
/** An API key as clients see it: without the hash of its secret. */
type PublicApiKey = Omit<ApiKey, "secretHash">;
/**
 * `permissionIds` are the key's team and global permissions. `resourceScopes` say which of the
 * team's resources the key reaches with them, for each kind of resource its permissions are about.
 */
export type ApiKeyWithPermissions = PublicApiKey & { permissionIds: string[]; resourceScopes: CredentialResourceScope[] };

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

const { secretHash: _secretHash, ...publicApiKeyColumns } = getTableColumns(apiKeys);

export async function getApiKeys(userId: string, teamId: string): Promise<ApiKeyWithPermissions[]> {
    const rows = await db
        .select(publicApiKeyColumns)
        .from(apiKeys)
        .where(and(eq(apiKeys.userId, userId), eq(apiKeys.teamId, teamId)));
    const [grantsByKey, globalPermissionsByKey] = await Promise.all([
        listPrincipalPermissionGrantsForIds("api_key", rows.map((row) => row.id), teamId),
        listPrincipalGlobalPermissionsForIds("api_key", rows.map((row) => row.id)),
    ]);

    return rows.map((row) => {
        const permissionGrants = grantsByKey.get(row.id) ?? [];

        return {
            ...row,
            permissionIds: [...permissionGrants.map(({ permissionId }) => permissionId), ...(globalPermissionsByKey.get(row.id) ?? [])],
            resourceScopes: credentialResourceScopes(permissionGrants),
        };
    });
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
    resourceScopes?: CredentialResourceScope[];
    teamId: string;
    userId: string;
}, executor: PermissionWriter) => setPrincipalPermissions({
    actorApiKeyId: input.actorApiKeyId,
    actorUserId: input.userId,
    ownerUserId: input.userId,
    permissionIds: input.permissionIds,
    principalId: input.apiKeyId,
    principalType: "api_key",
    resourceScopes: input.resourceScopes,
    teamId: input.teamId,
}, executor);

/**
 * Whether a request acts with a key issued for a team's signed assertion. A key deleted since the request
 * was authenticated may have been one, so it's refused.
 */
const actsWithClientAssertionKey = async (actorApiKeyId: string | undefined, reader: PermissionReader = db) => {
    if (!actorApiKeyId) {
        return false;
    }

    const [actor] = await reader.select({ name: apiKeys.name, type: apiKeys.type }).from(apiKeys).where(eq(apiKeys.id, actorApiKeyId));
    if (!actor) {
        throw new NotAuthorizedError("The API key of this request no longer exists");
    }

    return isClientAssertionKey(actor);
};

/**
 * Replaces a key's permissions with `permissionIds`. Without `resourceScopes`, the key keeps the
 * resources it is limited to, so a change that only names permissions never widens what it reaches.
 */
export const setApiKeyPermissions = async (input: {
    actorApiKeyId?: string;
    actorUserId: string;
    apiKeyId: string;
    permissionIds: string[];
    resourceScopes?: CredentialResourceScope[];
    teamId: string;
}) => db.transaction(async (tx) => {
    // Locking the key makes simultaneous changes, and a deletion, wait for each other
    const [apiKey] = await tx.select().from(apiKeys).where(eq(apiKeys.id, input.apiKeyId)).for("update");
    // Only the key's owner can change it, as only they can list and delete it
    if (!apiKey || apiKey.teamId !== input.teamId || apiKey.userId !== input.actorUserId) {
        return null;
    }

    const previous = await getApiKeyPermissions(apiKey.id, tx);
    const previousGrants = await listPrincipalPermissionGrants("api_key", apiKey.id, tx);
    // What it was limited to goes on for the kinds of resource its new permissions are still about
    const kept = previous.resourceScopes.filter(
        (resourceScope) =>
            resourceScope.access === "selected" &&
            input.permissionIds.some((permissionId) => getRegisteredPermission(permissionId)?.resourceScopeType === resourceScope.resourceType)
    );
    const permissions = await setPrincipalPermissions({
        actorApiKeyId: input.actorApiKeyId,
        actorUserId: input.actorUserId,
        ownerUserId: apiKey.userId,
        permissionIds: input.permissionIds,
        principalId: apiKey.id,
        principalType: "api_key",
        resourceScopes: input.resourceScopes ?? kept,
        teamId: input.teamId,
    }, tx);

    // An admin's own key acts in every team, which a team's signed assertion may not reach through it either
    if (!isClientAssertionKey(apiKey) && (await actsWithClientAssertionKey(input.actorApiKeyId, tx))) {
        const [owner] = await tx.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, apiKey.userId));
        const isWidened = (await listPrincipalPermissionGrants("api_key", apiKey.id, tx)).some(({ permissionId, resourceScope }) => {
            const held = previousGrants.find((grant) => grant.permissionId === permissionId);

            return !held || !resourceScopeContains(held.resourceScope, resourceScope);
        });
        if (owner?.isAdmin && isWidened) {
            throw new NotAuthorizedError("A token issued for a signed assertion can't give an administrator's API key more permissions");
        }
    }

    return { ...apiKey, ...permissions, previousPermissionIds: previous.permissionIds, previousResourceScopes: previous.resourceScopes };
});

/**
 * The team and global permissions a user can put on their own key: what they hold, and no more than
 * the key they act with. A key limited to some of the team's resources passes its permissions on
 * for those resources at most.
 */
export const getAvailableApiKeyPermissions = async (userId: string, teamId: string, actorApiKeyId?: string): Promise<Permission[]> => {
    const [teamIds, globalIds, actorKeyIds] = await Promise.all([
        listOwnerTeamPermissionIds(userId, teamId),
        listOwnerGlobalPermissionIds(userId),
        actorApiKeyId
            ? Promise.all([listPrincipalPermissionGrants("api_key", actorApiKeyId), listPrincipalGlobalPermissionIds("api_key", actorApiKeyId)]).then(
                ([grants, heldGlobalIds]) => [...grants.map((grant) => grant.permissionId), ...heldGlobalIds]
            )
            : null,
    ]);

    return [...teamIds, ...globalIds]
        .flatMap((id): Permission[] => {
            const permission = getRegisteredPermission(id);

            return permission && (!actorKeyIds || actorKeyIds.includes(id)) ? [permission] : [];
        })
        .toSorted((a, b) => a.id.localeCompare(b.id));
};

/**
 * Deletes the permissions of expired keys, which can't use them any more. The keys stay, so their audit
 * entries keep pointing at them. Returns how many keys had permissions.
 */
export const deleteExpiredApiKeyPermissions = async () => {
    const expiredKeyIds = db.select({ id: apiKeys.id }).from(apiKeys).where(lte(apiKeys.expiresAt, new Date()));
    const [deleted, deletedGlobal] = await Promise.all([
        db
            .delete(principalPermissions)
            .where(and(eq(principalPermissions.principalType, "api_key"), inArray(principalPermissions.principalId, expiredKeyIds)))
            .returning({ principalId: principalPermissions.principalId }),
        db
            .delete(principalGlobalPermissions)
            .where(and(eq(principalGlobalPermissions.principalType, "api_key"), inArray(principalGlobalPermissions.principalId, expiredKeyIds)))
            .returning({ principalId: principalGlobalPermissions.principalId }),
    ]);

    return new Set([...deleted, ...deletedGlobal].map((row) => row.principalId)).size;
};

/** The team and global permissions a key holds, and which of its team's resources it reaches with them. */
export const getApiKeyPermissions = async (apiKeyId: string, reader: PermissionReader = db) => {
    const [permissionGrants, globalPermissionIds] = await Promise.all([
        listPrincipalPermissionGrants("api_key", apiKeyId, reader),
        listPrincipalGlobalPermissionIds("api_key", apiKeyId, reader),
    ]);

    return {
        permissionIds: [...permissionGrants.map(({ permissionId }) => permissionId), ...globalPermissionIds],
        resourceScopes: credentialResourceScopes(permissionGrants),
    };
};

/** The team and global permissions a key holds. */
export const getApiKeyPermissionIds = async (apiKeyId: string, reader: PermissionReader = db) =>
    (await getApiKeyPermissions(apiKeyId, reader)).permissionIds;

export async function createApiKey({
    user,
    teamId,
    name,
    type,
    expiresInSeconds,
    permissionIds,
    resourceScopes,
    actorApiKeyId,
}: {
    user: { id: string; isAdmin: boolean },
    teamId: string,
    name: string,
    type: "basic" | "jwt",
    expiresInSeconds?: number,
    permissionIds?: string[],
    resourceScopes?: CredentialResourceScope[],
    actorApiKeyId?: string,
}) {

    // First check if client assertion is enabled for the team, then we won't allow creating API keys
    const isEnabled = await isApiKeyCreationPermitted(teamId);
    if (!isEnabled) {
        throw new Error("Client assertion is enabled for this team. API key creation is disabled.");
    }

    // The team may have stopped using assertions since, but the new key would reach what this one may not
    if (await actsWithClientAssertionKey(actorApiKeyId)) {
        throw new NotAuthorizedError("A token issued for a signed assertion can't create API keys");
    }

    if (type === "jwt") {
        return await createJwtApiKey({
          user,
          teamId,
          expiresInSeconds,
          name,
          permissionIds,
          resourceScopes,
          actorApiKeyId,
        });
    } else {
        const expiresAt = expiresInSeconds ? addSeconds(new Date(), expiresInSeconds) : null;

        return await createBasicApiKey(user.id, teamId, name, expiresAt, permissionIds, actorApiKeyId, resourceScopes);
    }
}

export async function createBasicApiKey(
    userId: string,
    teamId: string,
    name: string,
    expiresAt: Date | null = null,
    permissionIds?: string[],
    actorApiKeyId?: string,
    resourceScopes?: CredentialResourceScope[]
) {
    const secret = crypto.randomUUID();
    const readableSecret = "secret_" + secret.replace(/-/g, "");
    const secretHash = await bcrypt.hash(readableSecret, 10);

    return db.transaction(async (tx) => {
        const res = await tx
            .insert(apiKeys)
            .values({ expiresAt, name, secretHash, teamId, type: "basic", userId })
            .returning(publicApiKeyColumns);

        const attached = await attachApiKeyPermissions({
            actorApiKeyId,
            apiKeyId: res[0].id,
            permissionIds,
            resourceScopes,
            teamId,
            userId,
        }, tx);

        return {
            ...res[0],
            secret: readableSecret,
            ...attached,
        };
    });
    
}

export async function createJwtApiKey({user, teamId, expiresInSeconds, expirationDate, name, permissionIds, resourceScopes, actorApiKeyId}: {
    user: { id: string; isAdmin: boolean },
    teamId: string,
    expiresInSeconds?: number,
    expirationDate?: Date,
    name: string,
    permissionIds?: string[],
    resourceScopes?: CredentialResourceScope[],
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
            .returning(publicApiKeyColumns);
        const attached = await attachApiKeyPermissions({
            actorApiKeyId,
            apiKeyId: res[0].id,
            permissionIds,
            resourceScopes,
            teamId,
            userId: user.id,
        }, tx);

        return {
            ...res[0],
            jwt,
            ...attached,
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
        await tx
            .delete(principalGlobalPermissions)
            .where(and(eq(principalGlobalPermissions.principalType, "api_key"), eq(principalGlobalPermissions.principalId, apiKeyId)));
    }

    return deleted;
});
