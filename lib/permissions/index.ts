export type PermissionScope = "team" | "global";

/**
 * Which of a team's resources a granted team permission reaches: all of them, or only the
 * ones listed. A grant limited to resources that lists none reaches nothing. Not a
 * permission's `PermissionScope`, which says whether the permission applies in a team or
 * across the platform. A credential is given one resource
 * scope for each kind of resource, a `CredentialResourceScope`, and every permission it holds
 * about that kind reaches the same resources; this is what one of those permissions reaches,
 * as each check needs it.
 */
export type ResourceScope =
  | { access: "all" }
  | { resourceIds: string[]; resourceType: string; access: "selected" };

/** A resource a request acts on, to hold a grant's `ResourceScope` against. */
export type ScopedResource = { id: string; type: string };

/** A team permission a credential was given, with the resources it reaches. */
export type PermissionGrant = { permissionId: string; resourceScope: ResourceScope };

/**
 * Which of a team's resources of one kind a credential reaches, with every permission it holds
 * about that kind: all of them, or only the ones listed.
 * Stated for each kind, also when it is all of them, so the whole team is never read from
 * something that is missing.
 */
export type CredentialResourceScope =
  | { resourceType: string; access: "all" }
  | { resourceIds: string[]; resourceType: string; access: "selected" };

/**
 * What a user limited an OAuth consent to in one team: of the team's resources of one kind, only
 * the ones listed. Every permission granted there that can be limited to that kind reaches only those.
 */
export type ConsentResourceScope = { resourceIds: string[]; resourceType: string; teamId: string };

export const ALL_RESOURCE_SCOPE: ResourceScope = { access: "all" };

/** A grant of each permission for the whole team. */
export const teamPermissionGrants = (permissionIds: string[]): PermissionGrant[] =>
  permissionIds.map((permissionId) => ({ permissionId, resourceScope: ALL_RESOURCE_SCOPE }));

/**
 * Whether a grant's resource scope reaches what a request acts on. Without a resource, only a
 * grant for the whole team does: a check that names no resource can't tell which ones the
 * request touches, so a grant limited to some of them is refused rather than let through.
 */
export const resourceScopeCovers = (resourceScope: ResourceScope | null, resource?: ScopedResource | null): boolean => {
  if (!resourceScope) {
    return false;
  }

  if (resourceScope.access === "all") {
    return true;
  }

  return !!resource && resourceScope.resourceType === resource.type && resourceScope.resourceIds.includes(resource.id);
};

/** Whether `inner` reaches nothing that `outer` doesn't reach as well. */
export const resourceScopeContains = (outer: ResourceScope, inner: ResourceScope): boolean => {
  if (outer.access === "all") {
    return true;
  }

  return (
    inner.access === "selected" &&
    inner.resourceType === outer.resourceType &&
    inner.resourceIds.every((resourceId) => outer.resourceIds.includes(resourceId))
  );
};

/**
 * Whether an OAuth client can be granted the permission: `all` lets every client
 * ask for it, `opt_in` too but unticked on the consent screen, so the user grants
 * it deliberately. `never` keeps it to the user's own credentials, their browser
 * session and API keys: an app holding it could keep access after it's disconnected.
 *
 * A permission that doesn't state one is `never`, for a team and global, so a package decides
 * for each of its permissions that apps can have it. An app is only offered a global
 * permission its user was given explicitly.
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
  /**
   * The id of the `ResourceScopeType` a grant of the permission can be limited to.
   * Without one, the permission is only ever granted for the whole team.
   */
  resourceScopeType?: string;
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
  permission: Pick<Permission, "description" | "id" | "name" | "resource" | "resourceScopeType"> & { delegation: PermissionDelegation }
): Permission => ({
  ...permission,
  hasAdminPrerequisite: false,
  isAddedOnTeamCreation: true,
  isAddedOnTeamJoin: true,
  prerequisiteActorPermissionIds: ["core.team.manage"],
  scope: "team",
});

const registeredPermissions: Record<string, Permission> = {};

/**
 * A kind of resource within a team that a grant can be limited to. The package that owns the
 * resources registers it, so permissions stay unaware of what the resources are.
 */
export type ResourceScopeType = {
  /**
   * What limiting a credential to some of these resources does, in a sentence or two for whoever
   * chooses them: what it covers, and what stays for the whole team.
   */
  description?: string;
  id: string;
  /** The team's resources of this type, for whoever picks the ones a grant reaches. */
  listResources: (teamId: string) => Promise<{ id: string; name: string }[]>;
  /**
   * A few words that mark a permission a limit to some of these resources doesn't apply to, shown
   * next to its name while a credential is being limited: it says outright that the permission
   * isn't restricted by that choice.
   */
  notLimitedLabel?: string;
  /** What the resources are called, in plural. */
  name: string;
  /** The team permission that lets a credential see these resources, so only what it reaches is listed to it. */
  readPermissionId: string;
};

const registeredResourceScopeTypes: Record<string, ResourceScopeType> = {};

export const registerResourceScopeType = (resourceScopeType: ResourceScopeType) => {
  registeredResourceScopeTypes[resourceScopeType.id] = resourceScopeType;
};

export const getResourceScopeType = (id: string): ResourceScopeType | null => registeredResourceScopeTypes[id] ?? null;

export const getRegisteredResourceScopeTypes = (): ResourceScopeType[] => Object.values(registeredResourceScopeTypes);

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

/** The permissions any OAuth client can be granted, for a team or global. */
export const getDelegablePermissions = (): Permission[] =>
  getRegisteredPermissions().filter((permission) => permission.delegation !== "never");

export const getDelegablePermission = (permissionId: string): Permission | null =>
  getDelegablePermissions().find((permission) => permission.id === permissionId) ?? null;

export type OAuthPermissionClient = {
  allowedPermissions: string[] | null;
  kind: "dynamic" | "first_party";
};

/**
 * The grants a credential was given in one team, as they count: its permissions about one kind
 * of resource share one resource scope. A credential limited to some resources of a kind is
 * limited to them with every permission about that kind, also one stored as reaching them all,
 * as a permission is that only became about the kind after it was granted. Should the stored
 * lists differ, each reaches what all of them list, never more than any stored grant allows.
 * Without a limited grant of a kind, its permissions reach the whole team, as stored.
 *
 * Every reader of stored grants passes them through here, with all the grants of the credential
 * in the team at once, so what is enforced and what is reported never differ.
 */
export const effectivePermissionGrants = (permissionGrants: PermissionGrant[]): PermissionGrant[] => {
  const selected = new Map<string, string[]>();
  for (const { permissionId, resourceScope } of permissionGrants) {
    const resourceType = getRegisteredPermission(permissionId)?.resourceScopeType;
    if (!resourceType || resourceScope.access !== "selected") {
      continue;
    }

    const resourceIds = selected.get(resourceType);
    selected.set(resourceType, resourceIds ? resourceIds.filter((id) => resourceScope.resourceIds.includes(id)) : resourceScope.resourceIds);
  }

  return permissionGrants.map((grant) => {
    const resourceType = getRegisteredPermission(grant.permissionId)?.resourceScopeType;
    const resourceIds = resourceType ? selected.get(resourceType) : undefined;

    return resourceType && resourceIds
      ? { permissionId: grant.permissionId, resourceScope: { access: "selected", resourceIds: resourceIds.toSorted(), resourceType } }
      : grant;
  });
};

/**
 * A credential's resource scope for each kind of resource its permissions are about, sorted by
 * kind, from its grants in one team as `effectivePermissionGrants` gives them.
 */
export const credentialResourceScopes = (permissionGrants: PermissionGrant[]): CredentialResourceScope[] => {
  const byType = new Map<string, ResourceScope>();
  for (const { permissionId, resourceScope } of effectivePermissionGrants(permissionGrants)) {
    const resourceType = getRegisteredPermission(permissionId)?.resourceScopeType;
    if (resourceType) {
      byType.set(resourceType, resourceScope);
    }
  }

  return [...byType]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([resourceType, resourceScope]): CredentialResourceScope =>
      resourceScope.access === "selected" ? { access: "selected", resourceIds: resourceScope.resourceIds, resourceType } : { access: "all", resourceType }
    );
};

/**
 * Whether an OAuth client can be granted `permissionId`: any client can be granted
 * the delegable ones. A first-party client can also be granted the global permissions
 * its `allowedPermissions` explicitly lists, whatever their delegation.
 */
export const getClientGrantablePermission = (
  permissionId: string,
  client: OAuthPermissionClient
): Permission | null => {
  if (client.allowedPermissions !== null && !client.allowedPermissions.includes(permissionId)) {
    return null;
  }

  const permission = getRegisteredPermission(permissionId);
  if (!permission) {
    return null;
  }

  return permission.delegation !== "never" || isListedGlobalPermission(permission, client) ? permission : null;
};

/**
 * Whether the package that owns a first-party client listed this global permission for it.
 * Only for a permission the client can be granted, so one its `allowedPermissions` doesn't leave out.
 */
const isListedGlobalPermission = (permission: Permission, client: OAuthPermissionClient) =>
  permission.scope === "global" && client.kind === "first_party" && client.allowedPermissions !== null;

/** The permissions an OAuth client can be granted when it omits `scope`. */
export const getClientGrantablePermissions = (client: OAuthPermissionClient): Permission[] => {
  const candidates =
    client.kind === "first_party" && client.allowedPermissions !== null
      ? client.allowedPermissions
          .map((permissionId) => getClientGrantablePermission(permissionId, client))
          .filter((permission): permission is Permission => permission !== null)
      : getDelegablePermissions().filter((permission) => getClientGrantablePermission(permission.id, client) !== null);

  return candidates;
};

export function registerPermission(permission: Permission) {
  registeredPermissions[permission.id] = {
    scope: "team",
    hasAdminPrerequisite: permission.scope === "global",
    isAddedOnTeamCreation: false,
    isAddedOnTeamJoin: false,
    isIndividualOnly: false,
    ...permission,
    // Last, so an explicit `undefined` doesn't open it to apps either
    delegation: permission.delegation ?? "never",
  };
}

/** The team permissions a role can hold. */
export const getRolePermissions = (): Permission[] =>
  getRegisteredPermissionsByScope("team").filter((permission) => !permission.isIndividualOnly);

/**
 * A role every new team starts with. The team gets its own copy, which it can change, rename and
 * delete like any role it makes itself: nothing ties the copy back to this definition.
 */
export type StartingRole = {
  description: string;
  /** Holds every permission a role can hold, as registered when the team gets the role. */
  hasEveryPermission?: boolean;
  /** The role the team's creator gets. What it doesn't cover of the creator's permissions is granted to them directly. */
  isGivenToCreator?: boolean;
  /** Names the role among the starting roles, so another package can add its permissions to it. */
  key: string;
  name: string;
  permissionIds: string[];
  /** Where the role comes in the team's list of roles, lowest first, whichever package loads first. */
  position: number;
};

const startingRoles: Record<string, StartingRole> = {};
const startingRoleAdditions: Record<string, string[]> = {};

export function registerStartingRole(role: StartingRole) {
  startingRoles[role.key] = role;
}

/** Adds permissions to a starting role another package registers, whichever of the two loads first. */
export function addStartingRolePermissions(key: string, permissionIds: string[]) {
  startingRoleAdditions[key] = [...(startingRoleAdditions[key] ?? []), ...permissionIds];
}

/** The starting roles with the permissions they hold now, left without any that a role can't hold. */
export const getStartingRoles = (): StartingRole[] => {
  const allowed = new Set(getRolePermissions().map((permission) => permission.id));

  return Object.values(startingRoles).toSorted((a, b) => a.position - b.position).map((role) => ({
    ...role,
    permissionIds: role.hasEveryPermission
      ? [...allowed]
      : [...new Set([...role.permissionIds, ...(startingRoleAdditions[role.key] ?? [])])].filter((id) => allowed.has(id)),
  }));
};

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

registerPermission({
  // Admin access must stay with the admin's own credentials
  delegation: "never",
  description: "Administer users and global permissions",
  hasAdminPrerequisite: true,
  id: "core.admin",
  name: "Administration",
  prerequisiteActorPermissionIds: [],
  scope: "global",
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
