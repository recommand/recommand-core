import { removeTeamFromGrants } from "@core/data/oauth-grants";
import { apiKeys, principalPermissions, teamMembers, userPermissions, users } from "@core/db/schema";
import { emitBackendEvent, CORE_BACKEND_EVENTS } from "@core/lib/backend-events";
import { getTeamJoinPermissions } from "@core/lib/permissions";
import { db } from "@recommand/db";
import { and, eq, inArray } from "drizzle-orm";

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

export async function addTeamMember(teamId: string, userId: string) {
  const res = await db.transaction(async (tx) => {
    const members = await tx
      .insert(teamMembers)
      .values({ teamId, userId })
      .returning();
    const joinPermissions = getTeamJoinPermissions();
    if (joinPermissions.length > 0) {
      await tx
        .insert(userPermissions)
        .values(joinPermissions.map((permission) => ({ permissionId: permission.id, teamId, userId })))
        .onConflictDoNothing();
    }

    return members;
  });
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_ADDED, { teamId, userId });
  return res;
}

export async function removeTeamMember(teamId: string, userId: string) {
  const res = await db.transaction(async (tx) => {
    // Locked first, so an OAuth grant being made for this member either finishes
    // before the team is taken out of it, or finds the member gone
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
    }

    await tx.delete(userPermissions)
      .where(and(eq(userPermissions.teamId, teamId), eq(userPermissions.userId, userId)));
    await removeTeamFromGrants(teamId, { executor: tx, userId });

    return tx.delete(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
  });
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_REMOVED, { teamId, userId });
  return res;
}

/**
 * Whether removing the user would leave the team without an active member who can manage it.
 * Only members who confirmed their email count, and Recommand admins with support access do not.
 */
export async function wouldLeaveTeamWithoutManager(teamId: string, userId: string): Promise<boolean> {
  const managers = await db
    .select({ userId: userPermissions.userId })
    .from(userPermissions)
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, userPermissions.teamId), eq(teamMembers.userId, userPermissions.userId)))
    .innerJoin(users, eq(users.id, userPermissions.userId))
    .where(and(
      eq(userPermissions.teamId, teamId),
      eq(userPermissions.permissionId, "core.team.manage"),
      eq(users.emailVerified, true),
      eq(users.isAdmin, false),
    ));
  const managerIds = managers.map((manager) => manager.userId);
  return managerIds.includes(userId) && managerIds.length === 1;
}

export async function isTeamMember(teamId: string, userId: string): Promise<boolean> {
  const result = await db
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
