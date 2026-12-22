export type PermissionScope = "team" | "global";

/**
 * Whether an OAuth client can be granted the permission: `all` lets every client
 * ask for it, `opt_in` too but unticked on the consent screen, so the user grants
 * it deliberately. `never` keeps it to the user's own credentials, their browser
 * session and API keys: an app holding it could keep access after it's disconnected.
 */
export type PermissionDelegation = "all" | "opt_in" | "never";

export type Permission = {
  id: string;
  name: string;
  description?: string;
  scope?: PermissionScope;
  delegation?: PermissionDelegation;
  prerequisiteActorPermissionIds: string[];
  /** What the permission is about, as the dashboard groups permissions, such as `API keys`. */
  resource?: string;
  hasAdminPrerequisite?: boolean;
  isAddedOnTeamCreation?: boolean;
  /** Granted to every user who joins a team, so a new member can do what members could before the permission existed. */
  isAddedOnTeamJoin?: boolean;
  /** Given to one member at a time and never through a role, so changing a role can't take it from everyone who holds it. */
  isIndividualOnly?: boolean;
}

/**
 * A team permission that guards an existing team route: the creator and every new member get it.
 * It states its `delegation`, so a new permission is never offered to OAuth clients by accident.
 */
export const memberPermission = (
  permission: Pick<Permission, "description" | "id" | "name" | "resource"> & { delegation: PermissionDelegation }
): Permission => ({
  ...permission,
  hasAdminPrerequisite: false,
  isAddedOnTeamCreation: true,
  isAddedOnTeamJoin: true,
  prerequisiteActorPermissionIds: ["core.team.manage"],
  scope: "team",
});

const registeredPermissions: Record<string, Permission> = {};

export function getRegisteredPermissions(): Permission[] {
  return Object.values(registeredPermissions);
}

export function getRegisteredPermissionsByScope(scope: PermissionScope): Permission[] {
  return Object.values(registeredPermissions).filter((permission) => permission.scope === scope);
}

export function getTeamCreationPermissions(): Permission[] {
  return getRegisteredPermissionsByScope("team").filter((permission) => permission.isAddedOnTeamCreation);
}

export const getTeamJoinPermissions = (): Permission[] =>
  getRegisteredPermissionsByScope("team").filter((permission) => permission.isAddedOnTeamJoin);

export function getRegisteredPermission(permissionId: string): Permission | null {
  return registeredPermissions[permissionId] ?? null;
}

/** The team permissions OAuth clients can be granted. */
export const getDelegablePermissions = (): Permission[] =>
  getRegisteredPermissionsByScope("team").filter((permission) => permission.delegation !== "never");

export const getDelegablePermission = (permissionId: string): Permission | null =>
  getDelegablePermissions().find((permission) => permission.id === permissionId) ?? null;

export function registerPermission(permission: Permission) {
  registeredPermissions[permission.id] = {
    scope: "team",
    delegation: "never",
    hasAdminPrerequisite: permission.scope === "global",
    isAddedOnTeamCreation: false,
    isAddedOnTeamJoin: false,
    isIndividualOnly: false,
    ...permission,
  };
}

/** The team permissions a role can hold. */
export const getRolePermissions = (): Permission[] =>
  getRegisteredPermissionsByScope("team").filter((permission) => !permission.isIndividualOnly);

registerPermission({
  // An app could invite an account of its own and keep access after it's disconnected
  delegation: "never",
  description: "Manage the team and its members",
  hasAdminPrerequisite: false,
  id: "core.team.manage",
  isAddedOnTeamCreation: true,
  // A team always keeps a member who holds it, which is only checked where it is granted directly
  isIndividualOnly: true,
  name: "Manage team",
  prerequisiteActorPermissionIds: ["core.team.manage"],
  resource: "Team",
  scope: "team",
});

// Every member could use these routes before they required a permission, so every member gets them
[
  // An app could create a key of its own and keep access after it's disconnected
  { delegation: "never" as const, description: "Delete API keys, which stops every client that uses them", id: "core.api_keys.delete", name: "Delete API keys", resource: "API keys" },
  { delegation: "never" as const, description: "See API keys and the permissions they hold", id: "core.api_keys.read", name: "Read API keys", resource: "API keys" },
  { delegation: "never" as const, description: "Create API keys and change their permissions", id: "core.api_keys.write", name: "Manage API keys", resource: "API keys" },
  // Colleagues' email addresses: only when the user chooses to share them
  { delegation: "opt_in" as const, description: "See who is in the team, with their email addresses", id: "core.members.read", name: "Read members", resource: "Members" },
  { delegation: "all" as const, description: "Delete automation rules, so they no longer react to events", id: "core.rules.delete", name: "Delete rules", resource: "Rules" },
  { delegation: "all" as const, description: "See automation rules, their deliveries and the events they can react to", id: "core.rules.read", name: "Read rules", resource: "Rules" },
  // A rule keeps sending the team's events wherever the app pointed it
  { delegation: "opt_in" as const, description: "Create and change automation rules, and retry their deliveries", id: "core.rules.write", name: "Manage rules", resource: "Rules" },
].forEach((permission) => registerPermission(memberPermission(permission)));
