import type { SearchResult } from '@core/lib/search-ui-config';

/** How many recently opened results the search keeps per user and team. */
export const SEARCH_HISTORY_SIZE = 8;

const storageKey = (userId: string, teamId: string) => `recommand.search.recent.${userId}.${teamId}`;

const isSearchResult = (value: unknown): value is SearchResult =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SearchResult).scope === 'string' &&
  typeof (value as SearchResult).key === 'string' &&
  typeof (value as SearchResult).href === 'string';

/**
 * The results a user recently opened from the search in one team, newest
 * first. Kept in this browser only; a history that cannot be read is empty.
 */
export function readSearchHistory(userId: string, teamId: string): SearchResult[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(userId, teamId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isSearchResult).slice(0, SEARCH_HISTORY_SIZE) : [];
  } catch {
    return [];
  }
}

export function writeSearchHistory(userId: string, teamId: string, results: SearchResult[]) {
  try {
    localStorage.setItem(storageKey(userId, teamId), JSON.stringify(results.slice(0, SEARCH_HISTORY_SIZE)));
  } catch {
    // A full or blocked storage only costs the history.
  }
}

/** Puts an opened result at the top of the history, once. */
export function rememberSearchResult(userId: string, teamId: string, result: SearchResult): SearchResult[] {
  const history = [result, ...readSearchHistory(userId, teamId).filter((entry) => entry.key !== result.key)];
  writeSearchHistory(userId, teamId, history);
  return history.slice(0, SEARCH_HISTORY_SIZE);
}
