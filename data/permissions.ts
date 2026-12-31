import {
  teamMemberRoles,
  teamRolePermissions,
  teamRoles,
  userGlobalPermissions,
  userPermissions,
  users,
  teamMembers,
  teams,
} from "@core/db/schema";
import { emitBackendEvent, CORE_BACKEND_EVENTS } from "@core/lib/backend-events";
import {
  getRegisteredPermission,
  getRegisteredPermissionsByScope,
  type Permission,
  type PermissionScope,
} from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, asc, eq, exists, inArray, or, sql } from "drizzle-orm";

export type UserPermission = typeof userPermissions.$inferSelect;
export type UserGlobalPermission = typeof userGlobalPermissions.$inferSelect;

export class PermissionNotRegisteredError extends Error {
  constructor(permissionId: string) {
    super(`Permission "${permissionId}" is not registered`);
    this.name = "PermissionNotRegisteredError";
  }
}

export class InvalidPermissionScopeError extends Error {
  constructor(
    permissionId: string,
    expectedScope: PermissionScope,
    actualScope: PermissionScope,
  ) {
    super(
      `Permission "${permissionId}" has scope "${actualScope}" but "${expectedScope}" was expected`,
    );
    this.name = "InvalidPermissionScopeError";
  }
}

export class NotAuthorizedError extends Error {
  constructor(message = "User is not authorized to perform this action") {
    super(message);
    this.name = "NotAuthorizedError";
  }
}

export class LastTeamManagerError extends Error {
  constructor() {
    super("The team would be left without an active member who can manage it");
    this.name = "LastTeamManagerError";
  }
}

/** Reads with `db`, or with the transaction a caller is in, so it doesn't wait for a second connection. */
export type PermissionReader = Pick<typeof db, "select">;

/** The permission that lets a member invite others, change permissions and delete the team. */
const TEAM_MANAGE_PERMISSION = "core.team.manage";

/**
 * Refuses, with `LastTeamManagerError`, to let the user lose `core.team.manage` in the team
 * when they are its only active manager: the only member with a confirmed email who holds it.
 * Recommand admins with support access don't count. Call it inside the transaction that takes
 * the permission away. It locks the team's row first, so concurrent removals and revocations
 * in the same team wait for each other and each one counts the managers the previous one left.
 */
export const assertTeamKeepsManager = async (tx: PermissionReader, teamId: string, userId: string) => {
  // `NO KEY UPDATE` still lets rows that reference the team be inserted meanwhile
  await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for("no key update");
  const managers = await tx
    .select({ userId: userPermissions.userId })
    .from(userPermissions)
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, userPermissions.teamId), eq(teamMembers.userId, userPermissions.userId)))
    .innerJoin(users, eq(users.id, userPermissions.userId))
    .where(and(
      eq(userPermissions.teamId, teamId),
      eq(userPermissions.permissionId, TEAM_MANAGE_PERMISSION),
      eq(users.emailVerified, true),
      eq(users.isAdmin, false),
    ));
  const managerIds = managers.map((manager) => manager.userId);
  if (managerIds.length === 1 && managerIds[0] === userId) {
    throw new LastTeamManagerError();
  }
};

/**
 * The team's active managers, as `assertTeamKeepsManager` counts them: members with a confirmed email
 * who hold `core.team.manage`, without Recommand admins with support access.
 */
export const listActiveTeamManagers = async (teamId: string, reader: PermissionReader = db) =>
  reader
    .select({ email: users.email, language: users.language })
    .from(userPermissions)
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, userPermissions.teamId), eq(teamMembers.userId, userPermissions.userId)))
    .innerJoin(users, eq(users.id, userPermissions.userId))
    .where(and(
      eq(userPermissions.teamId, teamId),
      eq(userPermissions.permissionId, TEAM_MANAGE_PERMISSION),
      eq(users.emailVerified, true),
      eq(users.isAdmin, false),
    ));

async function isUserAdmin(userId: string, reader: PermissionReader = db): Promise<boolean> {
  const [user] = await reader
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return user?.isAdmin ?? false;
}

const isTeamMember = async (userId: string, teamId: string, reader: PermissionReader = db): Promise<boolean> => {
  const membership = await reader
    .select()
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, userId), eq(teamMembers.teamId, teamId)))
    .limit(1);

  return membership.length > 0;
};

async function canAccessTeamPermissions(
  userId: string,
  teamId: string,
  reader: PermissionReader = db,
): Promise<boolean> {
  if (await isUserAdmin(userId, reader)) {
    return true;
  }

  return isTeamMember(userId, teamId, reader);
}

/**
 * The team permissions the user's roles in the team give. A permission a role can't hold is
 * left out, whatever the rows say.
 */
const listRolePermissionIds = async (userId: string, teamId: string, reader: PermissionReader = db): Promise<string[]> => {
  const rows = await reader
    .select({ permissionId: teamRolePermissions.permissionId })
    .from(teamMemberRoles)
    .innerJoin(teamRolePermissions, eq(teamRolePermissions.roleId, teamMemberRoles.roleId))
    .where(and(eq(teamMemberRoles.userId, userId), eq(teamMemberRoles.teamId, teamId)));

  return [...new Set(rows.map((row) => row.permissionId))].filter((permissionId) => {
    const permission = getRegisteredPermission(permissionId);

    return permission?.scope === "team" && !permission.isIndividualOnly;
  });
};

/** The names of the user's roles in the team that give the permission. */
export const listRoleNamesGiving = async (userId: string, teamId: string, permissionId: string): Promise<string[]> => {
  if (getRegisteredPermission(permissionId)?.isIndividualOnly) {
    return [];
  }

  const rows = await db
    .select({ name: teamRoles.name })
    .from(teamMemberRoles)
    .innerJoin(teamRoles, eq(teamRoles.id, teamMemberRoles.roleId))
    .innerJoin(teamRolePermissions, eq(teamRolePermissions.roleId, teamMemberRoles.roleId))
    .where(and(eq(teamMemberRoles.userId, userId), eq(teamMemberRoles.teamId, teamId), eq(teamRolePermissions.permissionId, permissionId)))
    .orderBy(asc(teamRoles.name));

  return rows.map((row) => row.name);
};

/**
 * What the user's rows give them in the team: the permissions granted to them directly, plus
 * the ones their roles give. It doesn't check that they are a member.
 */
export const listEffectiveTeamPermissionIds = async (userId: string, teamId: string, reader: PermissionReader = db): Promise<string[]> => {
  const direct = await reader
    .select({ permissionId: userPermissions.permissionId })
    .from(userPermissions)
    .where(and(eq(userPermissions.userId, userId), eq(userPermissions.teamId, teamId)));
  const viaRoles = await listRolePermissionIds(userId, teamId, reader);

  return [...new Set([
    ...direct.map((row) => row.permissionId).filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "team"),
    ...viaRoles,
  ])];
};

function assertPermissionScope(
  permission: Permission,
  expectedScope: PermissionScope,
): void {
  if (permission.scope !== expectedScope) {
    throw new InvalidPermissionScopeError(
      permission.id,
      expectedScope,
      permission.scope ?? "team",
    );
  }
}

/**
 * The permissions among these that the actor may not give or take in the team. Every way of
 * giving one goes by this rule: granting it directly, putting it in a role, and giving a
 * member a role that holds it. Inside a transaction, pass it as the reader.
 */
export const listPermissionsActorCannotModify = async (
  actorUserId: string,
  teamId: string,
  permissions: Permission[],
  reader: PermissionReader = db,
): Promise<Permission[]> => {
  permissions.forEach((permission) => assertPermissionScope(permission, "team"));

  if (await isUserAdmin(actorUserId, reader)) {
    return [];
  }

  if (!(await isTeamMember(actorUserId, teamId, reader))) {
    return permissions;
  }

  const held = new Set(await listEffectiveTeamPermissionIds(actorUserId, teamId, reader));

  return permissions.filter(
    (permission) =>
      permission.hasAdminPrerequisite ||
      !permission.prerequisiteActorPermissionIds.every((permissionId) => held.has(permissionId)),
  );
};

export const canActorModifyTeamPermission = async (actorUserId: string, teamId: string, permission: Permission): Promise<boolean> =>
  (await listPermissionsActorCannotModify(actorUserId, teamId, [permission])).length === 0;

async function canActorModifyGlobalPermission(
  actorUserId: string,
  permission: Permission,
): Promise<boolean> {
  assertPermissionScope(permission, "global");

  const isAdmin = await isUserAdmin(actorUserId);
  if (isAdmin) {
    return true;
  }

  if (permission.hasAdminPrerequisite) {
    return false;
  }

  if (permission.prerequisiteActorPermissionIds.length === 0) {
    return true;
  }

  const actorPermissions = await db
    .select({ permissionId: userGlobalPermissions.permissionId })
    .from(userGlobalPermissions)
    .where(
      and(
        eq(userGlobalPermissions.userId, actorUserId),
        inArray(
          userGlobalPermissions.permissionId,
          permission.prerequisiteActorPermissionIds,
        ),
      ),
    );

  const actorPermissionIds = new Set(
    actorPermissions.map((actorPermission) => actorPermission.permissionId),
  );

  return permission.prerequisiteActorPermissionIds.every((permissionId) =>
    actorPermissionIds.has(permissionId),
  );
}

export async function grantPermission(
  userId: string,
  teamId: string,
  permissionId: string,
  grantedByUserId: string,
): Promise<UserPermission> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    throw new PermissionNotRegisteredError(permissionId);
  }

  assertPermissionScope(permission, "team");

  const canAccess = await canAccessTeamPermissions(userId, teamId);
  if (!canAccess) {
    throw new NotAuthorizedError(
      "User must be a member of the team to be granted permissions",
    );
  }

  const canModify = await canActorModifyTeamPermission(
    grantedByUserId,
    teamId,
    permission,
  );
  if (!canModify) {
    throw new NotAuthorizedError(
      "You don't have permission to grant this permission",
    );
  }

  const [result] = await db
    .insert(userPermissions)
    .values({ userId, teamId, permissionId, grantedByUserId })
    .onConflictDoNothing()
    .returning();

  if (result) {
    await emitBackendEvent(CORE_BACKEND_EVENTS.PERMISSION_GRANTED, {
      scope: "team" as const,
      userId,
      teamId,
      permissionId,
      grantedByUserId,
    });
  }

  return result;
}

export async function grantGlobalPermission(
  userId: string,
  permissionId: string,
  grantedByUserId: string,
): Promise<UserGlobalPermission> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    throw new PermissionNotRegisteredError(permissionId);
  }

  assertPermissionScope(permission, "global");

  const canModify = await canActorModifyGlobalPermission(
    grantedByUserId,
    permission,
  );
  if (!canModify) {
    throw new NotAuthorizedError(
      "You don't have permission to grant this permission",
    );
  }

  const [result] = await db
    .insert(userGlobalPermissions)
    .values({ userId, permissionId, grantedByUserId })
    .onConflictDoNothing()
    .returning();

  if (result) {
    await emitBackendEvent(CORE_BACKEND_EVENTS.PERMISSION_GRANTED, {
      scope: "global" as const,
      userId,
      permissionId,
      grantedByUserId,
    });
  }

  return result;
}

export async function revokePermission(
  userId: string,
  teamId: string,
  permissionId: string,
  revokedByUserId: string,
): Promise<boolean> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    throw new PermissionNotRegisteredError(permissionId);
  }

  assertPermissionScope(permission, "team");

  const canAccess = await canAccessTeamPermissions(userId, teamId);
  if (!canAccess) {
    throw new NotAuthorizedError(
      "User must be a member of the team to have permissions revoked",
    );
  }

  const canModify = await canActorModifyTeamPermission(
    revokedByUserId,
    teamId,
    permission,
  );
  if (!canModify) {
    throw new NotAuthorizedError(
      "You don't have permission to revoke this permission",
    );
  }

  const result = await db.transaction(async (tx) => {
    if (permissionId === TEAM_MANAGE_PERMISSION) {
      await assertTeamKeepsManager(tx, teamId, userId);
    }

    return tx
      .delete(userPermissions)
      .where(
        and(
          eq(userPermissions.userId, userId),
          eq(userPermissions.teamId, teamId),
          eq(userPermissions.permissionId, permissionId),
        ),
      );
  });

  const wasRevoked = (result.rowCount ?? 0) > 0;

  if (wasRevoked) {
    await emitBackendEvent(CORE_BACKEND_EVENTS.PERMISSION_REVOKED, {
      scope: "team" as const,
      userId,
      teamId,
      permissionId,
      revokedByUserId,
    });
  }

  return wasRevoked;
}

export async function revokeGlobalPermission(
  userId: string,
  permissionId: string,
  revokedByUserId: string,
): Promise<boolean> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    throw new PermissionNotRegisteredError(permissionId);
  }

  assertPermissionScope(permission, "global");

  const canModify = await canActorModifyGlobalPermission(
    revokedByUserId,
    permission,
  );
  if (!canModify) {
    throw new NotAuthorizedError(
      "You don't have permission to revoke this permission",
    );
  }

  const result = await db
    .delete(userGlobalPermissions)
    .where(
      and(
        eq(userGlobalPermissions.userId, userId),
        eq(userGlobalPermissions.permissionId, permissionId),
      ),
    );

  const wasRevoked = (result.rowCount ?? 0) > 0;

  if (wasRevoked) {
    await emitBackendEvent(CORE_BACKEND_EVENTS.PERMISSION_REVOKED, {
      scope: "global" as const,
      userId,
      permissionId,
      revokedByUserId,
    });
  }

  return wasRevoked;
}

export async function hasGlobalPermission(
  userId: string,
  permissionId: string,
): Promise<boolean> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission || permission.scope !== "global") {
    return false;
  }

  if (await isUserAdmin(userId)) {
    return true;
  }

  const result = await db
    .select()
    .from(userGlobalPermissions)
    .where(
      and(
        eq(userGlobalPermissions.userId, userId),
        eq(userGlobalPermissions.permissionId, permissionId),
      ),
    )
    .limit(1);

  return result.length > 0;
}

export async function hasPermission(
  userId: string,
  teamId: string,
  permissionId: string,
): Promise<boolean> {
  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    return false;
  }

  if (permission.scope === "global") {
    return hasGlobalPermission(userId, permissionId);
  }

  if (await isUserAdmin(userId)) {
    return true;
  }

  // Admins returned above, so membership is all that's left to check
  if (!(await isTeamMember(userId, teamId))) {
    return false;
  }

  const result = await db
    .select()
    .from(userPermissions)
    .where(
      and(
        eq(userPermissions.userId, userId),
        eq(userPermissions.teamId, teamId),
        eq(userPermissions.permissionId, permissionId),
      ),
    )
    .limit(1);
  if (result.length > 0) {
    return true;
  }

  return (await listRolePermissionIds(userId, teamId)).includes(permissionId);
}

/**
 * Which of `userIds` are members of the team and hold the team permission there,
 * as `hasPermission` decides it for one user: granted directly, through a role, or
 * because they are an admin. A permission that isn't registered is held by nobody.
 */
export const listMembersWithPermission = async (
  teamId: string,
  userIds: string[],
  permissionId: string,
  reader: PermissionReader = db
): Promise<string[]> => {
  const permission = getRegisteredPermission(permissionId);
  if (userIds.length === 0 || permission?.scope !== "team") {
    return [];
  }

  const isGrantedDirectly = exists(
    reader
      .select({ one: sql`1` })
      .from(userPermissions)
      .where(
        and(
          eq(userPermissions.teamId, teamMembers.teamId),
          eq(userPermissions.userId, teamMembers.userId),
          eq(userPermissions.permissionId, permissionId),
        ),
      ),
  );
  const isGivenByRole = exists(
    reader
      .select({ one: sql`1` })
      .from(teamMemberRoles)
      .innerJoin(teamRolePermissions, eq(teamRolePermissions.roleId, teamMemberRoles.roleId))
      .where(
        and(
          eq(teamMemberRoles.teamId, teamMembers.teamId),
          eq(teamMemberRoles.userId, teamMembers.userId),
          eq(teamRolePermissions.permissionId, permissionId),
        ),
      ),
  );

  const rows = await reader
    .select({ userId: users.id })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        eq(teamMembers.teamId, teamId),
        inArray(teamMembers.userId, userIds),
        // A role can't give a permission that is only granted individually, whatever the rows say
        or(eq(users.isAdmin, true), isGrantedDirectly, permission.isIndividualOnly ? undefined : isGivenByRole),
      ),
    );

  return rows.map((row) => row.userId);
};

export const listOwnerTeamPermissionIds = async (
  userId: string,
  teamId: string,
  reader: PermissionReader = db
): Promise<string[]> => {
  if (await isUserAdmin(userId, reader)) {
    return getRegisteredPermissionsByScope("team").map((permission) => permission.id);
  }

  if (!(await isTeamMember(userId, teamId, reader))) {
    return [];
  }

  return listEffectiveTeamPermissionIds(userId, teamId, reader);
};

/** The global permissions a user holds, as `hasGlobalPermission` decides them one at a time: an admin holds them all. */
export const listOwnerGlobalPermissionIds = async (
  userId: string,
  reader: PermissionReader = db
): Promise<string[]> => {
  if (await isUserAdmin(userId, reader)) {
    return getRegisteredPermissionsByScope("global").map((permission) => permission.id);
  }

  return listExplicitGlobalPermissionIds(userId, reader);
};

/**
 * The global permissions a user was given, without the admin bypass, for
 * credentials that must never carry admin access, such as OAuth grants. A
 * transaction passes itself, so it reads what it locked.
 */
export const listExplicitGlobalPermissionIds = async (
  userId: string,
  reader: PermissionReader = db,
): Promise<string[]> => {
  const rows = await reader
    .select({ permissionId: userGlobalPermissions.permissionId })
    .from(userGlobalPermissions)
    .where(eq(userGlobalPermissions.userId, userId));

  return rows
    .map((row) => row.permissionId)
    .filter((permissionId) => getRegisteredPermission(permissionId)?.scope === "global");
};

/**
 * The team permissions a user holds as a member of the team, without the admin
 * bypass, for credentials that must never carry admin access, such as OAuth
 * grants. A transaction passes itself, so it reads what it locked.
 */
export const listMemberTeamPermissionIds = async (
  userId: string,
  teamId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<string[]> => {
  if (!(await isTeamMember(userId, teamId, executor))) {
    return [];
  }

  return listEffectiveTeamPermissionIds(userId, teamId, executor);
};

/** The permissions granted to the user directly in the team. What their roles give isn't among them. */
export async function getUserPermissionsForTeam(
  userId: string,
  teamId: string,
  reader: PermissionReader = db,
): Promise<UserPermission[]> {
  const canAccess = await canAccessTeamPermissions(userId, teamId, reader);
  if (!canAccess) {
    return [];
  }

  const permissions = await reader
    .select()
    .from(userPermissions)
    .where(
      and(eq(userPermissions.userId, userId), eq(userPermissions.teamId, teamId)),
    );

  return permissions.filter(
    (permission) =>
      getRegisteredPermission(permission.permissionId)?.scope === "team",
  );
}

export async function getUserGlobalPermissions(
  userId: string,
): Promise<UserGlobalPermission[]> {
  const permissions = await db
    .select()
    .from(userGlobalPermissions)
    .where(eq(userGlobalPermissions.userId, userId));

  return permissions.filter(
    (permission) =>
      getRegisteredPermission(permission.permissionId)?.scope === "global",
  );
}

/** The team permissions the actor may give or take in the team. */
export const getGrantablePermissions = async (actorUserId: string, teamId: string): Promise<Permission[]> => {
  const permissions = getRegisteredPermissionsByScope("team");
  const refused = new Set(await listPermissionsActorCannotModify(actorUserId, teamId, permissions));

  return permissions.filter((permission) => !refused.has(permission));
};

export async function getGrantableGlobalPermissions(
  actorUserId: string,
): Promise<Permission[]> {
  const allPermissions = getRegisteredPermissionsByScope("global");

  const isAdmin = await isUserAdmin(actorUserId);
  if (isAdmin) {
    return allPermissions;
  }

  const actorPermissions = await db
    .select({ permissionId: userGlobalPermissions.permissionId })
    .from(userGlobalPermissions)
    .where(eq(userGlobalPermissions.userId, actorUserId));

  const actorPermissionIds = new Set(
    actorPermissions.map((actorPermission) => actorPermission.permissionId),
  );

  return allPermissions.filter(
    (permission) =>
      (permission.hasAdminPrerequisite ? isAdmin : true) &&
      permission.prerequisiteActorPermissionIds.every((permissionId) =>
        actorPermissionIds.has(permissionId),
      ),
  );
}
