// Within a resource, reading comes first, then changing, the other actions, and deleting last
export const actionRank = (permissionId: string) => {
  const action = permissionId.slice(permissionId.lastIndexOf(".") + 1);

  return { delete: 3, read: 0, write: 1 }[action] ?? 2;
};

export type GroupablePermission = { delegation: string; id: string; resource: string | null };

export type PermissionGroup<P extends GroupablePermission> = {
  /** The resource as registered, or an empty string for permissions without one. */
  resource: string;
  /** Whether the group holds a permission that is only granted when the user ticks it. */
  hasOptIn: boolean;
  permissions: P[];
};

/**
 * Groups permissions per resource, in reading order. Groups with a permission the
 * user has to tick deliberately come first, so they are seen; within each part
 * groups are alphabetical by `resourceName`, with permissions without a resource last.
 */
export const groupPermissions = <P extends GroupablePermission>(
  permissions: P[],
  resourceName: (resource: string) => string,
  language?: string
): PermissionGroup<P>[] => {
  const resources = [...new Set(permissions.map((permission) => permission.resource ?? ""))];
  const groups = resources.map((resource) => {
    const group = permissions
      .filter((permission) => (permission.resource ?? "") === resource)
      .toSorted((a, b) => actionRank(a.id) - actionRank(b.id));

    return { hasOptIn: group.some((permission) => permission.delegation === "opt_in"), permissions: group, resource };
  });

  return groups.toSorted(
    (a, b) =>
      Number(b.hasOptIn) - Number(a.hasOptIn) ||
      Number(a.resource === "") - Number(b.resource === "") ||
      resourceName(a.resource).localeCompare(resourceName(b.resource), language)
  );
};

/**
 * The groups to show before folding the rest away: at least `limit`, and never a
 * group with a permission the user has to tick deliberately. Folding a single group
 * saves nothing, so it is shown instead.
 */
export const splitFolded = <G extends { hasOptIn: boolean }>(groups: G[], limit: number) => {
  const shown = Math.max(limit, groups.filter((group) => group.hasOptIn).length);
  if (groups.length - shown <= 1) {
    return { folded: [], visible: groups };
  }

  return { folded: groups.slice(shown), visible: groups.slice(0, shown) };
};
