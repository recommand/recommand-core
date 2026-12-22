import { teamMemberRoles, teamRolePermissions, teamRoles, userPermissions } from "@core/db/schema";
import { getStartingRoles, getTeamCreationPermissions } from "@core/lib/permissions";
import type { db } from "@recommand/db";
import { eq } from "drizzle-orm";
import { monotonicFactory } from "ulid";

// What sets up a team's roles inside the transaction that creates the team. Nothing here opens a
// connection of its own, so the code that creates a team can be used without a database module.
type RoleWriter = Pick<typeof db, "insert" | "select">;

/**
 * Gives a member the roles they hold without checking who asks. The caller has decided that:
 * `setMemberRoles` for a change, the invite for a new member.
 */
export const insertMemberRoles = async (
  tx: RoleWriter,
  input: { assignedByUserId: string | null; roleIds: string[]; teamId: string; userId: string },
) => {
  if (input.roleIds.length === 0) {
    return;
  }

  await tx
    .insert(teamMemberRoles)
    .values(input.roleIds.map((roleId) => ({ assignedByUserId: input.assignedByUserId, roleId, teamId: input.teamId, userId: input.userId })))
    .onConflictDoNothing();
};

type AddedStartingRole = { id: string; isGivenToCreator: boolean; permissionIds: string[] };

/**
 * Gives a team the roles every team starts with. A name the team already uses is skipped: that
 * role is the team's own.
 */
export const addStartingRoles = async (tx: RoleWriter, teamId: string): Promise<AddedStartingRole[]> => {
  const nextId = monotonicFactory();
  const taken = new Set(
    (await tx.select({ name: teamRoles.name }).from(teamRoles).where(eq(teamRoles.teamId, teamId))).map((role) => role.name.toLowerCase()),
  );
  const added: AddedStartingRole[] = [];
  for (const role of getStartingRoles().filter((candidate) => !taken.has(candidate.name.toLowerCase()))) {
    // Ids that sort in the order the roles are registered, which is the order they are listed in
    const id = `role_${nextId()}`;
    await tx.insert(teamRoles).values({ description: role.description, id, name: role.name, teamId });
    if (role.permissionIds.length > 0) {
      await tx.insert(teamRolePermissions).values(role.permissionIds.map((permissionId) => ({ permissionId, roleId: id })));
    }
    added.push({ id, isGivenToCreator: !!role.isGivenToCreator, permissionIds: role.permissionIds });
  }

  return added;
};

/**
 * What a team's creator can do in the team they just made: the starting role meant for them, and
 * directly whatever else a creator gets, such as managing the team. Without such a role, all of it directly.
 */
export const addCreatorAccess = async (tx: RoleWriter, teamId: string, userId: string) => {
  const creatorRole = (await addStartingRoles(tx, teamId)).find((role) => role.isGivenToCreator);
  if (creatorRole) {
    await insertMemberRoles(tx, { assignedByUserId: null, roleIds: [creatorRole.id], teamId, userId });
  }

  const covered = new Set(creatorRole?.permissionIds ?? []);
  const direct = getTeamCreationPermissions().filter((permission) => !covered.has(permission.id));
  if (direct.length > 0) {
    await tx.insert(userPermissions).values(
      // System-granted on team creation
      direct.map((permission) => ({ grantedByUserId: null, permissionId: permission.id, teamId, userId })),
    );
  }
};
