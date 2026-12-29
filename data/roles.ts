import { teamMemberRoles, teamMembers, teamRolePermissions, teamRoles } from "@core/db/schema";
import { emitBackendEvent, CORE_BACKEND_EVENTS } from "@core/lib/backend-events";
import { getRegisteredPermission, type Permission } from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { insertMemberRoles } from "./starting-roles";
import {
  InvalidPermissionScopeError,
  listPermissionsActorCannotModify,
  NotAuthorizedError,
  PermissionNotRegisteredError,
  type PermissionReader,
} from "./permissions";

export type TeamRole = {
  createdAt: Date;
  description: string;
  id: string;
  /** The members who hold the role, invited ones included. */
  memberIds: string[];
  name: string;
  permissionIds: string[];
  teamId: string;
  updatedAt: Date;
};

export class RoleNotFoundError extends Error {
  constructor(roleId: string) {
    super(`Role "${roleId}" doesn't exist in this team`);
    this.name = "RoleNotFoundError";
  }
}

export class RoleNameTakenError extends Error {
  constructor(name: string) {
    super(`The team already has a role named "${name}"`);
    this.name = "RoleNameTakenError";
  }
}

export class RoleInUseError extends Error {
  constructor(readonly memberIds: string[]) {
    super("The role is still held by members of the team");
    this.name = "RoleInUseError";
  }
}

export class IndividualOnlyPermissionError extends Error {
  constructor(readonly permissionId: string) {
    super(`Permission "${permissionId}" is given to one member at a time and can't be in a role`);
    this.name = "IndividualOnlyPermissionError";
  }
}

/** A role holds registered team permissions, and none of the ones given to one member at a time. */
const toRolePermissions = (permissionIds: string[]): Permission[] =>
  [...new Set(permissionIds)].map((permissionId) => {
    const permission = getRegisteredPermission(permissionId);
    if (!permission) {
      throw new PermissionNotRegisteredError(permissionId);
    }
    if (permission.scope !== "team") {
      throw new InvalidPermissionScopeError(permissionId, "team", permission.scope ?? "team");
    }
    if (permission.isIndividualOnly) {
      throw new IndividualOnlyPermissionError(permissionId);
    }

    return permission;
  });

const isRolePermission = (permissionId: string) => {
  const permission = getRegisteredPermission(permissionId);

  return permission?.scope === "team" && !permission.isIndividualOnly;
};

const assertActorMayModify = async (reader: PermissionReader, actorUserId: string, teamId: string, permissionIds: string[], verb: string) => {
  const permissions = permissionIds.map(getRegisteredPermission).filter((permission): permission is Permission => !!permission);
  const refused = await listPermissionsActorCannotModify(actorUserId, teamId, permissions, reader);
  if (refused.length > 0) {
    throw new NotAuthorizedError(`You don't have permission to ${verb} ${refused.map((permission) => permission.id).join(", ")}`);
  }
};

const isUniqueViolation = (error: unknown) =>
  [error, (error as { cause?: unknown } | null)?.cause].some((candidate) => (candidate as { code?: string } | null)?.code === "23505");

const assertNameIsFree = async (reader: PermissionReader, teamId: string, name: string, exceptRoleId?: string) => {
  const taken = await reader
    .select({ id: teamRoles.id })
    .from(teamRoles)
    .where(and(eq(teamRoles.teamId, teamId), sql`lower(${teamRoles.name}) = lower(${name})`));
  if (taken.some((role) => role.id !== exceptRoleId)) {
    throw new RoleNameTakenError(name);
  }
};

/** The order roles are listed in everywhere. Names are unique within a team, whatever their case. */
export const byRoleName = asc(sql`lower(${teamRoles.name})`);

/** The team's roles by name, each with the permissions it holds and the members who hold it. */
export const listTeamRoles = async (teamId: string, reader: PermissionReader = db): Promise<TeamRole[]> => {
  const roles = await reader
    .select()
    .from(teamRoles)
    .where(eq(teamRoles.teamId, teamId))
    .orderBy(byRoleName);
  if (roles.length === 0) {
    return [];
  }

  const roleIds = roles.map((role) => role.id);
  const permissions = await reader
    .select({ permissionId: teamRolePermissions.permissionId, roleId: teamRolePermissions.roleId })
    .from(teamRolePermissions)
    .where(inArray(teamRolePermissions.roleId, roleIds));
  const holders = await reader
    .select({ roleId: teamMemberRoles.roleId, userId: teamMemberRoles.userId })
    .from(teamMemberRoles)
    .where(eq(teamMemberRoles.teamId, teamId));

  return roles.map((role) => ({
    ...role,
    memberIds: holders.filter((holder) => holder.roleId === role.id).map((holder) => holder.userId),
    // A permission that is no longer registered stays stored and gives nothing
    permissionIds: permissions.filter((row) => row.roleId === role.id && isRolePermission(row.permissionId)).map((row) => row.permissionId),
  }));
};

export const getTeamRole = async (teamId: string, roleId: string, reader: PermissionReader = db): Promise<TeamRole | null> =>
  (await listTeamRoles(teamId, reader)).find((role) => role.id === roleId) ?? null;

export const createTeamRole = async (input: {
  actorUserId: string;
  description?: string;
  name: string;
  permissionIds: string[];
  teamId: string;
}): Promise<TeamRole> => {
  const permissions = toRolePermissions(input.permissionIds);
  await assertActorMayModify(db, input.actorUserId, input.teamId, permissions.map((permission) => permission.id), "put these in a role:");

  let role: TeamRole;
  try {
    role = await db.transaction(async (tx) => {
      await assertNameIsFree(tx, input.teamId, input.name);
      const [created] = await tx
        .insert(teamRoles)
        .values({ description: input.description ?? "", name: input.name, teamId: input.teamId })
        .returning();
      if (permissions.length > 0) {
        await tx.insert(teamRolePermissions).values(permissions.map((permission) => ({ permissionId: permission.id, roleId: created!.id })));
      }

      return { ...created!, memberIds: [], permissionIds: permissions.map((permission) => permission.id) };
    });
  } catch (error) {
    throw isUniqueViolation(error) ? new RoleNameTakenError(input.name) : error;
  }

  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_ROLE_CREATED, { actorUserId: input.actorUserId, role });

  return role;
};

/**
 * Changes a role's name, description or permissions. What every member who holds the role can do
 * changes with it at once, and with that what their API keys and connected apps can do.
 */
export const updateTeamRole = async (input: {
  actorUserId: string;
  description?: string;
  name?: string;
  permissionIds?: string[];
  roleId: string;
  teamId: string;
}): Promise<{ addedPermissionIds: string[]; before: TeamRole; removedPermissionIds: string[]; role: TeamRole }> => {
  const wanted = input.permissionIds ? toRolePermissions(input.permissionIds).map((permission) => permission.id) : null;

  let result: { addedPermissionIds: string[]; before: TeamRole; removedPermissionIds: string[]; role: TeamRole };
  try {
    result = await db.transaction(async (tx) => {
      // Locked, so two changes to the same role wait for each other
      const [locked] = await tx
        .select({ id: teamRoles.id })
        .from(teamRoles)
        .where(and(eq(teamRoles.id, input.roleId), eq(teamRoles.teamId, input.teamId)))
        .for("update");
      const before = locked ? await getTeamRole(input.teamId, input.roleId, tx) : null;
      if (!before) {
        throw new RoleNotFoundError(input.roleId);
      }

      const addedPermissionIds = wanted ? wanted.filter((permissionId) => !before.permissionIds.includes(permissionId)) : [];
      const removedPermissionIds = wanted ? before.permissionIds.filter((permissionId) => !wanted.includes(permissionId)) : [];
      await assertActorMayModify(tx, input.actorUserId, input.teamId, [...addedPermissionIds, ...removedPermissionIds], "change these in a role:");

      if (input.name !== undefined && input.name !== before.name) {
        await assertNameIsFree(tx, input.teamId, input.name, input.roleId);
      }
      const [updated] = await tx
        .update(teamRoles)
        .set({ description: input.description ?? before.description, name: input.name ?? before.name })
        .where(eq(teamRoles.id, input.roleId))
        .returning();
      if (removedPermissionIds.length > 0) {
        await tx
          .delete(teamRolePermissions)
          .where(and(eq(teamRolePermissions.roleId, input.roleId), inArray(teamRolePermissions.permissionId, removedPermissionIds)));
      }
      if (addedPermissionIds.length > 0) {
        await tx
          .insert(teamRolePermissions)
          .values(addedPermissionIds.map((permissionId) => ({ permissionId, roleId: input.roleId })))
          .onConflictDoNothing();
      }

      return {
        addedPermissionIds,
        before,
        removedPermissionIds,
        role: { ...before, ...updated!, permissionIds: wanted ?? before.permissionIds },
      };
    });
  } catch (error) {
    throw isUniqueViolation(error) ? new RoleNameTakenError(input.name ?? "") : error;
  }

  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_ROLE_UPDATED, { actorUserId: input.actorUserId, ...result });

  return result;
};

/** Deletes a role nobody holds. One that a member, invited or active, still holds is refused with `RoleInUseError`. */
export const deleteTeamRole = async (input: { actorUserId: string; roleId: string; teamId: string }): Promise<TeamRole> => {
  const role = await db.transaction(async (tx) => {
    // Giving a member the role locks its row too, so it waits for this, and then finds the role gone
    const [locked] = await tx
      .select({ id: teamRoles.id })
      .from(teamRoles)
      .where(and(eq(teamRoles.id, input.roleId), eq(teamRoles.teamId, input.teamId)))
      .for("update");
    const before = locked ? await getTeamRole(input.teamId, input.roleId, tx) : null;
    if (!before) {
      throw new RoleNotFoundError(input.roleId);
    }
    if (before.memberIds.length > 0) {
      throw new RoleInUseError(before.memberIds);
    }

    await tx.delete(teamRoles).where(eq(teamRoles.id, input.roleId));

    return before;
  });

  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_ROLE_DELETED, { actorUserId: input.actorUserId, role });

  return role;
};

/** The roles each of the team's members holds. */
export const listMemberRoleIds = async (teamId: string, reader: PermissionReader = db): Promise<Map<string, string[]>> => {
  const rows = await reader
    .select({ roleId: teamMemberRoles.roleId, userId: teamMemberRoles.userId })
    .from(teamMemberRoles)
    .innerJoin(teamRoles, eq(teamRoles.id, teamMemberRoles.roleId))
    .where(eq(teamMemberRoles.teamId, teamId))
    .orderBy(byRoleName);
  const byMember = new Map<string, string[]>();
  rows.forEach((row) => byMember.set(row.userId, [...(byMember.get(row.userId) ?? []), row.roleId]));

  return byMember;
};

/** The team's roles among these, or `RoleNotFoundError` for the first that isn't one. */
export const getTeamRolesById = async (teamId: string, roleIds: string[], reader: PermissionReader = db): Promise<TeamRole[]> => {
  const roles = await listTeamRoles(teamId, reader);

  return [...new Set(roleIds)].map((roleId) => {
    const role = roles.find((candidate) => candidate.id === roleId);
    if (!role) {
      throw new RoleNotFoundError(roleId);
    }

    return role;
  });
};

/** Checks that the actor may give or take every permission these roles hold. */
export const assertActorMayAssignRoles = async (actorUserId: string, teamId: string, roles: TeamRole[], reader: PermissionReader = db) =>
  assertActorMayModify(reader, actorUserId, teamId, [...new Set(roles.flatMap((role) => role.permissionIds))], "give or take roles that hold");

/**
 * Replaces the roles a member holds. A role only adds: what the member holds directly stays as it is.
 * No role holds the permission to manage the team, so this never leaves a team without a manager.
 */
export const setMemberRoles = async (input: {
  actorUserId: string;
  roleIds: string[];
  teamId: string;
  userId: string;
}): Promise<{ addedRoleIds: string[]; removedRoleIds: string[]; roleIds: string[] }> => {
  const result = await db.transaction(async (tx) => {
    const [member] = await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, input.teamId), eq(teamMembers.userId, input.userId)))
      .for("update");
    if (!member) {
      throw new NotAuthorizedError("User must be a member of the team to be given roles");
    }

    if (input.roleIds.length > 0) {
      // Locked, so a role being deleted either goes first and is missing below, or waits and finds it held
      await tx
        .select({ id: teamRoles.id })
        .from(teamRoles)
        .where(and(eq(teamRoles.teamId, input.teamId), inArray(teamRoles.id, input.roleIds)))
        .for("share");
    }
    const wanted = await getTeamRolesById(input.teamId, input.roleIds, tx);
    const current = (await listMemberRoleIds(input.teamId, tx)).get(input.userId) ?? [];
    const addedRoleIds = wanted.map((role) => role.id).filter((roleId) => !current.includes(roleId));
    const removedRoleIds = current.filter((roleId) => !wanted.some((role) => role.id === roleId));
    const changed = await getTeamRolesById(input.teamId, [...addedRoleIds, ...removedRoleIds], tx);
    await assertActorMayAssignRoles(input.actorUserId, input.teamId, changed, tx);

    if (removedRoleIds.length > 0) {
      await tx
        .delete(teamMemberRoles)
        .where(and(
          eq(teamMemberRoles.teamId, input.teamId),
          eq(teamMemberRoles.userId, input.userId),
          inArray(teamMemberRoles.roleId, removedRoleIds),
        ));
    }
    await insertMemberRoles(tx, { assignedByUserId: input.actorUserId, roleIds: addedRoleIds, teamId: input.teamId, userId: input.userId });

    return { addedRoleIds, removedRoleIds, roleIds: wanted.map((role) => role.id) };
  });

  if (result.addedRoleIds.length > 0 || result.removedRoleIds.length > 0) {
    await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_ROLES_CHANGED, {
      actorUserId: input.actorUserId,
      teamId: input.teamId,
      userId: input.userId,
      ...result,
    });
  }

  return result;
};
