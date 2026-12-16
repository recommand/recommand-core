export type ConsentChoices = {
  permissions: { delegation: "all" | "opt_in"; id: string; scope: "global" | "team" }[];
  teams: { id: string; permissionIds: string[] }[];
};

export const listHeldGlobalPermissionIds = (consent: Pick<ConsentChoices, "permissions">) =>
  consent.permissions.filter((permission) => permission.scope === "global").map((permission) => permission.id);

// What the picked teams and the user's held global permissions can give the app
export const listOfferedPermissionIds = (consent: ConsentChoices, teamIds: string[]) =>
  new Set([
    ...consent.teams.filter((team) => teamIds.includes(team.id)).flatMap((team) => team.permissionIds),
    ...listHeldGlobalPermissionIds(consent),
  ]);

/**
 * What the consent screen starts with: one team, the first the user can grant
 * anything in, since the user adds others deliberately. What it and the user's
 * global permissions offer starts ticked, except what the user grants deliberately.
 */
export const selectInitialPermissionIds = (consent: ConsentChoices): { permissionIds: string[]; teamIds: string[] } => {
  const firstTeam = consent.teams.find((team) => team.permissionIds.length > 0);
  const teamIds = firstTeam ? [firstTeam.id] : [];
  const offered = listOfferedPermissionIds(consent, teamIds);

  return {
    permissionIds: consent.permissions
      .filter((permission) => offered.has(permission.id) && permission.delegation !== "opt_in")
      .map((permission) => permission.id),
    teamIds,
  };
};

/**
 * The permissions ticked once the user picks `nextTeamIds` instead of
 * `previousTeamIds`: the choices made so far are kept, and what the teams newly
 * offer is ticked, except what the user grants deliberately.
 */
export const selectOfferedPermissionIds = (
  consent: ConsentChoices,
  previousTeamIds: string[],
  nextTeamIds: string[],
  selectedIds: string[]
): string[] => {
  const before = listOfferedPermissionIds(consent, previousTeamIds);
  const after = listOfferedPermissionIds(consent, nextTeamIds);

  return consent.permissions
    .filter((permission) =>
      after.has(permission.id) && (before.has(permission.id) ? selectedIds.includes(permission.id) : permission.delegation !== "opt_in")
    )
    .map((permission) => permission.id);
};
