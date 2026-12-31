/** The query parameter that makes a page of the app open in this team, whichever team was active. */
export const TEAM_PARAM = "team";

/** The settings page where a member chooses their own notifications for a team. */
export const NOTIFICATION_SETTINGS_PATH = "/settings/notifications";

/** That page for one team. */
export function teamNotificationSettingsPath(teamId: string) {
  return `${NOTIFICATION_SETTINGS_PATH}?${new URLSearchParams({ [TEAM_PARAM]: teamId })}`;
}
