/**
 * Lets an app adapt the team settings page, under the `settings` UI config.
 */
export const SETTINGS_UI_CONFIG = 'settings';

export type SettingsUIConfig = {
  /**
   * Shown under "Delete team": when the app refuses to delete a team, such as
   * while the team still owns resources that have to be removed first.
   */
  deleteTeamHint?: string;
  /**
   * Says why the team cannot be deleted right now, or null when it can. The
   * page then disables "Delete team" and shows the reason. The server still
   * decides; this only saves a request that would be refused.
   */
  getDeleteTeamBlocker?: (teamId: string) => Promise<string | null>;
};
