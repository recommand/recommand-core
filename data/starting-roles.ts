import { teamMemberRoles } from "@core/db/schema";
import type { db } from "@recommand/db";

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
