import { removeTeamFromGrants } from "@core/data/oauth-grants";
import { assertTeamKeepsManager } from "@core/data/permissions";
import { byRoleName, RoleNotFoundError } from "@core/data/roles";
import { insertMemberRoles } from "@core/data/starting-roles";
import { apiKeys, principalGlobalPermissions, principalPermissions, teamMemberRoles, teamMembers, teamRoles, userPermissions, users } from "@core/db/schema";
import { emitBackendEvent, CORE_BACKEND_EVENTS } from "@core/lib/backend-events";
import { getRegisteredPermission, getTeamJoinPermissions } from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, eq, inArray } from "drizzle-orm";

export type TeamMemberWithRoles = MinimalTeamMember & {
  /** How many permissions the member holds directly, next to their roles. Managing the team isn't counted. */
  individualPermissionCount: number;
  /** Holds the permission to manage the team. It is only ever granted directly. */
  isManager: boolean;
  roles: { id: string; name: string }[];
};

/** The team's members with the roles each holds, for the member list. */
export async function getTeamMembersWithRoles(teamId: string): Promise<TeamMemberWithRoles[]> {
  const members = await getMinimalTeamMembers(teamId);
  const held = await db
    .select({ id: teamRoles.id, name: teamRoles.name, userId: teamMemberRoles.userId })
    .from(teamMemberRoles)
    .innerJoin(teamRoles, eq(teamRoles.id, teamMemberRoles.roleId))
    .where(eq(teamMemberRoles.teamId, teamId))
    .orderBy(byRoleName);
  const direct = (
    await db
      .select({ permissionId: userPermissions.permissionId, userId: userPermissions.userId })
      .from(userPermissions)
      .where(eq(userPermissions.teamId, teamId))
  ).filter((grant) => getRegisteredPermission(grant.permissionId)?.scope === "team");
  const managesTeam = (grant: { permissionId: string }) => grant.permissionId === "core.team.manage";

  return members.map((member) => ({
    ...member,
    individualPermissionCount: direct.filter((grant) => grant.userId === member.userId && !managesTeam(grant)).length,
    isManager: direct.some((grant) => grant.userId === member.userId && managesTeam(grant)),
    roles: held.filter((role) => role.userId === member.userId).map(({ id, name }) => ({ id, name })),
  }));
}

export type MinimalTeamMember = typeof teamMembers.$inferSelect & {
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
    isAdmin: boolean;
    language: string;
    createdAt: Date;
    updatedAt: Date;
  }
};

export async function getMinimalTeamMembers(teamId: string): Promise<MinimalTeamMember[]> {
  return await db
    .select({
      teamId: teamMembers.teamId,
      userId: teamMembers.userId,
      createdAt: teamMembers.createdAt,
      updatedAt: teamMembers.updatedAt,
      user: {
        id: users.id,
        email: users.email,
        emailVerified: users.emailVerified,
        isAdmin: users.isAdmin,
        language: users.language,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      },
    })
    .from(teamMembers)
    .innerJoin(users, eq(teamMembers.userId, users.id))
    .where(eq(teamMembers.teamId, teamId));
}

type TeamMemberTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type TeamMemberReader = Pick<typeof db, "select">;
type NewMemberRoles = { assignedByUserId?: string | null; roleIds?: string[] };

/**
 * Adds a member. Given roles, the member gets those and nothing else. Without any said, they get
 * the permissions every member got before roles existed, granted directly. What was still stored for
 * them from an earlier time in the team doesn't come back.
 */
export async function addTeamMemberInTx(
  tx: TeamMemberTx,
  teamId: string,
  userId: string,
  { assignedByUserId = null, roleIds }: NewMemberRoles = {},
) {
  const members = await tx
    .insert(teamMembers)
    .values({ teamId, userId })
    .returning();
  await tx.delete(userPermissions)
    .where(and(eq(userPermissions.teamId, teamId), eq(userPermissions.userId, userId)));
  await tx.delete(teamMemberRoles)
    .where(and(eq(teamMemberRoles.teamId, teamId), eq(teamMemberRoles.userId, userId)));
  if (roleIds) {
    // Locked, so a role being deleted either goes first and is missing here, or waits and finds it held
    const roles = roleIds.length > 0
      ? await tx
          .select({ id: teamRoles.id })
          .from(teamRoles)
          .where(and(eq(teamRoles.teamId, teamId), inArray(teamRoles.id, roleIds)))
          .for("share")
      : [];
    const missing = roleIds.find((roleId) => !roles.some((role) => role.id === roleId));
    if (missing) {
      throw new RoleNotFoundError(missing);
    }
    await insertMemberRoles(tx, { assignedByUserId, roleIds, teamId, userId });

    return members;
  }

  const joinPermissions = getTeamJoinPermissions();
  if (joinPermissions.length > 0) {
    await tx
      .insert(userPermissions)
      .values(joinPermissions.map((permission) => ({ permissionId: permission.id, teamId, userId })))
      .onConflictDoNothing();
  }

  return members;
}

export async function addTeamMember(teamId: string, userId: string, roles: NewMemberRoles = {}) {
  const res = await db.transaction((tx) => addTeamMemberInTx(tx, teamId, userId, roles));
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_ADDED, { teamId, userId });
  return res;
}

export async function removeTeamMemberInTx(tx: TeamMemberTx, teamId: string, userId: string) {
  await assertTeamKeepsManager(tx, teamId, userId);
  // Locked before anything is deleted, so an OAuth grant being made for this member
  // either finishes before the team is taken out of it, or finds the member gone
  await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
    .for("update");
  // Grants name their key without a foreign key. Deleting the keys first waits for a change to their
  // permissions that is under way, so the grants deleted next include the ones it wrote.
  const deletedKeys = await tx.delete(apiKeys)
    .where(and(eq(apiKeys.teamId, teamId), eq(apiKeys.userId, userId)))
    .returning({ id: apiKeys.id });
  if (deletedKeys.length > 0) {
    await tx.delete(principalPermissions)
      .where(and(
        eq(principalPermissions.principalType, "api_key"),
        inArray(principalPermissions.principalId, deletedKeys.map((key) => key.id)),
      ));
    await tx.delete(principalGlobalPermissions)
      .where(and(
        eq(principalGlobalPermissions.principalType, "api_key"),
        inArray(principalGlobalPermissions.principalId, deletedKeys.map((key) => key.id)),
      ));
  }

  await tx.delete(userPermissions)
    .where(and(eq(userPermissions.teamId, teamId), eq(userPermissions.userId, userId)));
  await tx.delete(teamMemberRoles)
    .where(and(eq(teamMemberRoles.teamId, teamId), eq(teamMemberRoles.userId, userId)));
  await removeTeamFromGrants(teamId, { executor: tx, userId });

  return tx.delete(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
}

export async function removeTeamMember(teamId: string, userId: string) {
  const res = await db.transaction((tx) => removeTeamMemberInTx(tx, teamId, userId));
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_REMOVED, { teamId, userId });
  return res;
}

export async function isTeamMember(teamId: string, userId: string, reader: TeamMemberReader = db): Promise<boolean> {
  const result = await reader
    .select()
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
    .limit(1);
  
  return result.length > 0;
}

export async function getUserByEmail(email: string) {
  const normalizedEmail = email.toLowerCase().trim();
  const result = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);
  
  return result.length > 0 ? result[0] : null;
}
