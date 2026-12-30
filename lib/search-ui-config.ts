import type { ComponentType, ReactNode } from 'react';

/**
 * The search in the top bar of every page, opened with ⌘K or Ctrl K, under the
 * `topbar.search` UI config. Core draws the field, the dialog, the keyboard
 * handling and the history of recently opened results; the app says what is
 * searched and how a result looks. Without a config the field is not shown.
 */
export const SEARCH_UI_CONFIG = 'topbar.search';

/**
 * One thing the search found, such as a document or a company. It is kept in
 * the browser's search history as it is, so `data` must survive JSON.
 */
export type SearchResult = {
  /** The scope the result belongs to, one of the config's `scopes`. */
  scope: string;
  /** Unique among all results, such as `document:doc_01J…`. */
  key: string;
  href: string;
  data: unknown;
};

export type SearchGroup = {
  scope: string;
  heading: string;
  results: SearchResult[];
  /** A last row that opens the full list of what was found, such as "Show all 128 documents". */
  more?: { label: string; href: string };
};

/** Something to do with what was found or typed, such as sending a document as the company found. */
export type SearchAction = {
  /** Unique among all actions and naming what it acts on, such as `send:c_01J…`. */
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  href: string;
};

export type SearchActionGroup = {
  id: string;
  heading: string;
  actions: SearchAction[];
};

export type SearchContext = {
  teamId: string;
  /** The scope the user narrowed the search to, or null for all. */
  scope: string | null;
  signal: AbortSignal;
};

export type SearchUIConfig = {
  placeholder: string;
  /** A short line on what is searched, shown in the dialog's footer. */
  hint: string;
  /**
   * What can be searched. The icon marks a scope's results in the list of
   * recent results, where scopes are mixed.
   */
  scopes: { id: string; label: string; icon: ComponentType<{ className?: string }> }[];
  search: (query: string, context: SearchContext) => Promise<SearchGroup[]>;
  renderResult: (result: SearchResult) => ReactNode;
  /**
   * What the user can do with a finished search, listed under its results. Only
   * shown when all scopes are searched, and not kept in the history.
   */
  actions?: (query: string, groups: SearchGroup[]) => SearchActionGroup[];
  /**
   * The history's results as they are now, leaving out those that no longer
   * exist or can no longer be opened. Without it the history is shown as it
   * was stored.
   */
  refreshRecent?: (results: SearchResult[], context: Omit<SearchContext, 'scope'>) => Promise<SearchResult[]>;
} | null;
