import type { Team } from '@core/data/teams';
import type { ReactNode } from 'react';

/** The UI config key under which an app adapts the API keys page. */
export const API_KEYS_UI_CONFIG = 'api-keys';

/**
 * How an app adapts the API keys page to its own API, set through the
 * `api-keys` UI config. Every field is optional and has a neutral default.
 */
export type ApiKeysUIConfig = {
  /** The team a key belongs to, in the list and the panel, such as its environment. Defaults to the team's name. */
  team?: (team: Team) => ReactNode;
  /** A path of the app's API that the "Try it" example calls. Defaults to the authentication check. */
  tryItPath?: string;
  /** Where the app lists the requests made with a key. Without it, the page doesn't link to them. */
  activityHref?: (apiKeyId: string) => string;
  /** The points under the list. */
  goodPractice?: { title: string; description: string }[];
};
