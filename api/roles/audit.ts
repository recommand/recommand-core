import type { TeamRole } from "@core/data/roles";

/** What the audit log keeps of a role when it is made, changed or deleted. */
export const roleSnapshot = (role: TeamRole) => ({
  description: role.description,
  name: role.name,
  permissionIds: [...role.permissionIds].sort(),
});
