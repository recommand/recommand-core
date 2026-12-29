import { removeTeamFromGrants } from "@core/data/oauth-grants";
import { addCreatorAccess } from "@core/data/starting-roles";
import { apiKeys, completedOnboardingSteps, principalGlobalPermissions, teamMembers, teams, users } from "@core/db/schema";
import { emitBackendEvent, CORE_BACKEND_EVENTS, type TeamDeletionEvent } from "@core/lib/backend-events";
import { CORE_ONBOARDING_STEPS } from "@core/lib/onboarding-steps";
import { presignUrl, isTeamLogoEnabled } from "@core/lib/s3";
import { createServerT, resolveSupportedLanguage, toSupportedLanguage } from "@core/lib/translations-server";
import { db } from "@recommand/db";
import { and, count, eq, inArray } from "drizzle-orm";

export type Team = typeof teams.$inferSelect;

/**
 * The language to write a team's notifications in.
 *
 * Notifications go to addresses configured on the team (support mailboxes,
 * company notification addresses, rule actions) rather than to a specific user,
 * so there is no recipient language to read. Teams set this on their settings
 * page; it starts out as the language of whoever created the team.
 */
export async function getTeamLanguage(teamId: string): Promise<string> {
  const [team] = await db
    .select({ language: teams.language })
    .from(teams)
    .where(eq(teams.id, teamId))
    .limit(1);

  return team?.language ?? "en";
}

export async function getUserTeams(userId: string) {
  const matchingTeams = await db
    .select()
    .from(teams)
    .innerJoin(teamMembers, eq(teams.id, teamMembers.teamId))
    .where(eq(teamMembers.userId, userId));
  return matchingTeams.map((team) => team.teams);
}

export async function getTeam(teamId: string) {
  const team = await db.select().from(teams).where(eq(teams.id, teamId));
  return team[0];
}

/**
 * The language a new team starts with. It has no members yet and so no language
 * of its own; the creator's is the only signal available. They can change it in
 * the team settings.
 */
export const getCreatorLanguage = async (userId: string): Promise<string> => {
  const [creator] = await db
    .select({ language: users.language })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return resolveSupportedLanguage(creator?.language);
};

export async function createTeam(
  userId: string,
  team: typeof teams.$inferInsert,
  {
    askForName = false,
  }: {
    /**
     * The team gets a placeholder name and the creator names it during
     * onboarding. Otherwise the name given is the one they chose.
     */
    askForName?: boolean;
  } = {}
) {
  const language = team.language ? await resolveSupportedLanguage(team.language) : await getCreatorLanguage(userId);
  const t = await createServerT(language);

  return await db.transaction(async (tx) => {
    const [newTeam] = await tx.insert(teams).values({ ...team, language }).returning();
    await tx.insert(teamMembers).values({
      userId,
      teamId: newTeam.id,
    });

    await addCreatorAccess(tx, newTeam.id, userId, t);

    if (!askForName) {
      await tx.insert(completedOnboardingSteps).values({
        userId,
        teamId: newTeam.id,
        stepId: CORE_ONBOARDING_STEPS.TEAM_NAME,
      });
    }

    await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_CREATED, {...newTeam, tx});
    await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_MEMBER_ADDED, { teamId: newTeam.id, userId, tx });
    return newTeam;
  });
}

export async function isMember(userId: string, teamId: string) {
  const [{ cnt }] = await db
    .select({ cnt: count() })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, userId), eq(teamMembers.teamId, teamId)));
  return cnt > 0;
}

export async function updateTeam(
  teamId: string,
  updates: Partial<Pick<typeof teams.$inferInsert, 'name' | 'teamDescription' | 'logoUrl' | 'language' | 'requireTwoFactor'>>
) {
  if (updates.language !== undefined) {
    const language = await toSupportedLanguage(updates.language);
    if (!language) {
      throw new Error(`Unsupported language: ${updates.language}`);
    }
    updates = { ...updates, language };
  }

  const [updatedTeam] = await db
    .update(teams)
    .set(updates)
    .where(eq(teams.id, teamId))
    .returning();
  return updatedTeam;
}

export function resolveTeamLogoUrl(team: Team): Team & { logoUrl: string | null } {
  if (!team.logoUrl || !isTeamLogoEnabled()) return team;
  return {
    ...team,
    logoUrl: presignUrl(team.logoUrl, { expiresIn: 7 * 24 * 60 * 60 }), // 7 days
  };
}

/**
 * Delete a team. `deletedBy` is the user who asked for it, passed on to the
 * listeners so whatever they change on the team's behalf can be attributed.
 */
export async function deleteTeam(teamId: string, options: { deletedBy?: string | null } = {}) {
  const event: TeamDeletionEvent = { teamId, deletedBy: options.deletedBy ?? null };
  // Allow other packages to veto the deletion (e.g. when the team still owns
  // resources that need to be cleaned up first). A throwing listener aborts the
  // delete before any data is removed.
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_BEFORE_DELETE, event);
  // The team's grant rows go with the team; this also deletes the grants left
  // without a team
  const deletedTeam = await db.transaction(async (tx) => {
    await removeTeamFromGrants(teamId, { executor: tx });
    // The team's keys go with the team, but their global permissions name no team
    await tx
      .delete(principalGlobalPermissions)
      .where(and(
        eq(principalGlobalPermissions.principalType, "api_key"),
        inArray(principalGlobalPermissions.principalId, tx.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.teamId, teamId)))
      ));

    return tx.delete(teams).where(eq(teams.id, teamId));
  });
  await emitBackendEvent(CORE_BACKEND_EVENTS.TEAM_DELETED, event);
  return deletedTeam;
}