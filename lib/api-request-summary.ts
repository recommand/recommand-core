import {
  type ApiRequestFilters,
  type ApiRequestSummary,
  ApiRequestSummaryTimeoutError,
  summarizeApiRequests,
} from "@core/data/api-requests";
import { type Cached, RefreshingCache } from "@core/lib/refreshing-cache";

/** A team's summary, or `timedOut` when its query ran into the time limit. */
export type ApiRequestSummaryResult = (ApiRequestSummary & { timedOut: false }) | { timedOut: true };

export type ApiRequestSummaryFilters = Omit<ApiRequestFilters, "status">;

const summaries = new RefreshingCache<ApiRequestSummaryResult>({
  freshMs: 60_000,
  staleMs: 5 * 60_000,
  retryMs: 60_000,
  maxEntries: 1_000,
});

// The filters as the caller chose them: a period arrives as whole days, so the key holds for the day
const cacheKey = (teamId: string, filters: ApiRequestSummaryFilters) =>
  JSON.stringify([
    teamId,
    filters.apiKeyId ? [...filters.apiKeyId].sort() : null,
    filters.method ? filters.method.map((method) => method.toUpperCase()).sort() : null,
    filters.route ?? null,
    filters.objectType ?? null,
    filters.objectId ?? null,
    filters.from?.toISOString() ?? null,
    filters.to?.toISOString() ?? null,
  ]);

/**
 * A team's request count, error count and p95 duration for the filters,
 * from a cache of at most a minute old, or up to five minutes while newer
 * figures are computed. A query that runs into its time limit is remembered
 * as `timedOut`, so it isn't run again for every caller.
 */
export function getApiRequestSummary(teamId: string, filters: ApiRequestSummaryFilters): Promise<Cached<ApiRequestSummaryResult>> {
  return summaries.get(cacheKey(teamId, filters), async () => {
    try {
      return { ...(await summarizeApiRequests(teamId, filters)), timedOut: false };
    } catch (error) {
      if (error instanceof ApiRequestSummaryTimeoutError) return { timedOut: true };
      throw error;
    }
  });
}
