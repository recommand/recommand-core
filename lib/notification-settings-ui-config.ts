import type { ReactNode } from 'react';

/**
 * Lets an app adapt the notifications settings page, under the
 * `notification-settings` UI config. The page has no tab of its own: an app
 * with kinds that are set per team registers the menu item for it.
 */
export const NOTIFICATION_SETTINGS_UI_CONFIG = 'notification-settings';

export type NotificationSettingsUIConfig = {
  /** A sentence after the page's own, about what the notifications cover. */
  coverage?: string;
  /** Shown next to the choices, such as pointers to what is set up elsewhere. */
  aside?: ReactNode;
};
