/** The settings page where a member chooses their own notifications for a team. */
export const NOTIFICATION_SETTINGS_PATH = "/settings/notifications";

/** That page for one team. It opens in this team, whichever team was active. */
export function teamNotificationSettingsPath(teamId: string) {
  return `${NOTIFICATION_SETTINGS_PATH}?${new URLSearchParams({ team: teamId })}`;
}
