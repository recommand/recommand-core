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
};
