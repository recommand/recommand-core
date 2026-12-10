import type { ReactNode } from 'react';

/**
 * The app's actions in the top bar of every page, such as its main action,
 * under the `topbar.actions` UI config. An element that renders nothing on
 * pages where it does not belong leaves the top bar as it is.
 */
export const TOPBAR_ACTIONS_UI_CONFIG = 'topbar.actions';

/**
 * Marks the work area as an environment other than the usual one, such as a
 * test team, under the `topbar.environment` UI config. The top bar then gets a
 * hatched band and its breadcrumbs start with `label`, which shows
 * `description` in a tooltip. Set it back to null to leave the environment.
 */
export const TOPBAR_ENVIRONMENT_UI_CONFIG = 'topbar.environment';

export type TopbarEnvironmentUIConfig = {
  label: string;
  description?: ReactNode;
} | null;
