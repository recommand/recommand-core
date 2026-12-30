import { apiKeys, apiRequests, teams } from "@core/db/schema";
import { db } from "@recommand/db";
import { and, asc, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { subDays } from "date-fns";

/** How long a recorded API request is kept, for every team. */
export const API_REQUEST_RETENTION_DAYS = 30;

export type ApiRequest = typeof apiRequests.$inferSelect;
export type NewApiRequest = typeof apiRequests.$inferInsert;

// Entries wait here and are written in batches, off the request path, so
// recording a request costs it no database round trip.
const FLUSH_INTERVAL_MS = 1_000;
const MAX_BATCH_SIZE = 500;
// When the database can't keep up, the oldest entries waiting are dropped rather than the process growing.
const MAX_PENDING = 10_000;
// Bodies beyond this many bytes waiting are left out of their entries, for the same reason
const MAX_PENDING_BODY_BYTES = 20 * 1024 * 1024;
// While the database can't take writes, a batch is tried again after a delay that doubles up to this
const MAX_RETRY_DELAY_MS = 30_000;

let pending: NewApiRequest[] = [];
let pendingBodyBytes = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let retryDelayMs = 0;
let retryAt = 0;

/**
 * Records a request to be written shortly. Never throws and never waits: a
 * request that could not be recorded is logged and otherwise ignored.
 */
export function recordApiRequest(entry: NewApiRequest) {
  entry = withoutNulCharacters(entry);
  if (entry.requestBody) {
    if (pendingBodyBytes + entry.requestBody.length > MAX_PENDING_BODY_BYTES) {
      entry = { ...entry, requestBody: null };
    } else {
      pendingBodyBytes += entry.requestBody.length;
    }
  }
  pending.push(entry);
  dropOldestBeyondLimit();
  if (pending.length >= MAX_BATCH_SIZE) {
    flushWhenDue();
  } else {
    flushSoon();
  }
}

// Postgres can't store the NUL character in text, and a client can put one in
// what it sends. It becomes U+FFFD, so the entry shows where it was.
function withoutNulCharacters(entry: NewApiRequest): NewApiRequest {
  let cleaned: Record<string, unknown> | null = null;
  for (const [field, value] of Object.entries(entry)) {
    if (typeof value === "string" && value.includes("\0")) {
      cleaned ??= { ...entry };
      cleaned[field] = value.replaceAll("\0", "\uFFFD");
    }
  }
  return (cleaned as NewApiRequest | null) ?? entry;
}

function dropOldestBeyondLimit() {
  if (pending.length <= MAX_PENDING) return;
  const dropped = pending.length - MAX_PENDING;
  pendingBodyBytes -= bodyBytes(pending.slice(0, dropped));
  pending = pending.slice(dropped);
  console.error(`Dropped ${dropped} API request log entries: the database is not keeping up`);
}

// Starts a flush now, unless writing failed a moment ago and the retry delay hasn't passed
function flushWhenDue() {
  if (Date.now() < retryAt) flushSoon();
  else void flushApiRequests();
}

function flushSoon() {
  if (flushTimer) return;
  flushTimer = setTimeout(
    () => {
      flushTimer = null;
      flushWhenDue();
    },
    Math.max(FLUSH_INTERVAL_MS, retryAt - Date.now())
  );
  flushTimer.unref?.();
}

// Entries still being put together, such as while a failed request's body is read
const preparing = new Set<Promise<void>>();

/**
 * Records a request once its entry is ready. A flush waits for it, so the
 * entry is written with the requests made before it. Never throws.
 */
export function recordApiRequestWhenReady(entry: Promise<NewApiRequest>) {
  const recorded: Promise<void> = entry
    .then(recordApiRequest, (error) => console.error("Could not put together an API request log entry", error))
    .finally(() => preparing.delete(recorded));
  preparing.add(recorded);
}

/**
 * Writes the entries waiting to be written. Resolves once they are, or once
 * writing them failed. Entries the database refuses are left out and the rest
 * written; when the database can't take writes at all, the entries wait for
 * the next try.
 */
export async function flushApiRequests(): Promise<void> {
  if (preparing.size > 0) await Promise.all(preparing);
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  // One write at a time; a flush asked for meanwhile follows it
  if (flushing) {
    await flushing;
    return flushApiRequests();
  }
  if (pending.length === 0) return;

  const batch = pending.splice(0, MAX_BATCH_SIZE);
  pendingBodyBytes -= bodyBytes(batch);
  let written = false;
  flushing = writeBatch(batch)
    .then((result) => {
      written = result;
    })
    .finally(() => {
      flushing = null;
    });
  await flushing;

  if (pending.length === 0) return;
  if (written && pending.length >= MAX_BATCH_SIZE) {
    await flushApiRequests();
  } else {
    flushSoon();
  }
}

/** Writes a batch, leaving out entries the database refuses. False when it can't be written now and waits again. */
async function writeBatch(batch: NewApiRequest[]): Promise<boolean> {
  try {
    const refused = await insertLeavingOutRefused(batch);
    retryDelayMs = 0;
    retryAt = 0;
    if (refused.length > 0) {
      console.error(
        `Left out ${refused.length} API request log entries the database refused (${describeError(refused[0].error)}):`,
        refused.map(({ entry }) => entry.id).join(", ")
      );
    }
    return true;
  } catch (error) {
    // Every entry goes back, also those a split batch already wrote: their IDs make writing them again a no-op
    pending = [...batch, ...pending];
    pendingBodyBytes += bodyBytes(batch);
    dropOldestBeyondLimit();
    retryDelayMs = Math.min(retryDelayMs * 2 || FLUSH_INTERVAL_MS, MAX_RETRY_DELAY_MS);
    retryAt = Date.now() + retryDelayMs;
    console.error(
      `Could not write ${batch.length} API request log entries, trying again in ${retryDelayMs / 1000} s: ${describeError(error)}`
    );
    return false;
  }
}

type RefusedEntry = { entry: NewApiRequest; error: unknown };

/**
 * Inserts the entries. When the database refuses one, the others are still
 * written: entries of a team deleted meanwhile are dropped, as the team's
 * other entries were, and otherwise the batch is split in halves until the
 * refused entries stand alone. Throws when the failure isn't about the entries.
 */
async function insertLeavingOutRefused(entries: NewApiRequest[]): Promise<RefusedEntry[]> {
  if (entries.length === 0) return [];
  try {
    await db.insert(apiRequests).values(entries).onConflictDoNothing();
    return [];
  } catch (error) {
    const code = sqlState(error);
    if (!isRefusedEntry(code)) throw error;
    if (code === FOREIGN_KEY_VIOLATION) {
      const teamIds = [...new Set(entries.map((entry) => entry.teamId))];
      const existing = new Set((await db.select({ id: teams.id }).from(teams).where(inArray(teams.id, teamIds))).map((team) => team.id));
      const ofExistingTeams = entries.filter((entry) => existing.has(entry.teamId));
      if (ofExistingTeams.length < entries.length) return insertLeavingOutRefused(ofExistingTeams);
    }
    if (entries.length === 1) return [{ entry: entries[0], error }];
    const middle = Math.ceil(entries.length / 2);
    return [...(await insertLeavingOutRefused(entries.slice(0, middle))), ...(await insertLeavingOutRefused(entries.slice(middle)))];
  }
}

const FOREIGN_KEY_VIOLATION = "23503";

// Data exceptions (22) and integrity constraint violations (23) are about the
// values written; any other failure, such as a lost connection, is not.
const isRefusedEntry = (code: string | undefined) => !!code && (code.startsWith("22") || code.startsWith("23"));

// Drizzle keeps the driver's error as its cause
const driverErrors = (error: unknown): { code?: unknown; message?: unknown }[] => {
  const errors = [];
  for (let current = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    errors.push(current as { code?: unknown; message?: unknown });
  }
  return errors;
};

const sqlState = (error: unknown): string | undefined => {
  const code = driverErrors(error).find((current) => typeof current.code === "string" && /^[0-9A-Z]{5}$/.test(current.code))?.code;
  return code as string | undefined;
};

// The driver's own message. Drizzle's message lists the values written, which can include request bodies.
const describeError = (error: unknown): string => {
  const errors = driverErrors(error);
  const driverError = errors.at(-1);
  const message = typeof driverError?.message === "string" ? driverError.message : String(error);
  const code = sqlState(error);
  return code ? `${code} ${message}` : message;
};

const bodyBytes = (entries: NewApiRequest[]) => entries.reduce((total, entry) => total + (entry.requestBody?.length ?? 0), 0);

export type StatusFilter = "2xx" | "3xx" | "4xx" | "5xx" | `${number}`;

export type ApiRequestFilters = {
  apiKeyId?: string[];
  status?: StatusFilter[];
  method?: string[];
  route?: string;
  objectType?: string;
  objectId?: string;
  from?: Date;
  to?: Date;
};

const statusCondition = (filter: StatusFilter): SQL | undefined => {
  const match = /^([1-5])xx$/i.exec(filter);
  if (match) {
    const floor = Number(match[1]) * 100;
    return and(gte(apiRequests.status, floor), lt(apiRequests.status, floor + 100));
  }
  const status = Number(filter);
  return Number.isInteger(status) ? eq(apiRequests.status, status) : undefined;
};

const filterConditions = (teamId: string, filters: ApiRequestFilters): SQL[] => {
  const conditions: (SQL | undefined)[] = [eq(apiRequests.teamId, teamId)];
  if (filters.apiKeyId?.length) conditions.push(inArray(apiRequests.apiKeyId, filters.apiKeyId));
  if (filters.method?.length) conditions.push(inArray(apiRequests.method, filters.method.map((method) => method.toUpperCase())));
  if (filters.status?.length) {
    const statusConditions = filters.status.map(statusCondition).filter((condition): condition is SQL => !!condition);
    if (statusConditions.length === 1) conditions.push(statusConditions[0]);
    else if (statusConditions.length > 1) conditions.push(or(...statusConditions));
  }
  if (filters.route) conditions.push(eq(apiRequests.route, filters.route));
  if (filters.objectType) conditions.push(eq(apiRequests.objectType, filters.objectType));
  if (filters.objectId) conditions.push(eq(apiRequests.objectId, filters.objectId));
  if (filters.from) conditions.push(gte(apiRequests.occurredAt, filters.from));
  if (filters.to) conditions.push(lt(apiRequests.occurredAt, filters.to));
  return conditions.filter((condition): condition is SQL => !!condition);
};

const apiRequestColumns = {
  id: apiRequests.id,
  occurredAt: apiRequests.occurredAt,
  method: apiRequests.method,
  route: apiRequests.route,
  path: apiRequests.path,
  query: apiRequests.query,
  status: apiRequests.status,
  durationMs: apiRequests.durationMs,
  apiKeyId: apiRequests.apiKeyId,
  apiKeyName: apiKeys.name,
  objectType: apiRequests.objectType,
  objectId: apiRequests.objectId,
  errorMessage: apiRequests.errorMessage,
};

export type ApiRequestEntry = {
  id: string;
  occurredAt: Date;
  method: string;
  route: string;
  path: string;
  /** The query string without its `?`, when there was one. */
  query: string | null;
  status: number;
  durationMs: number;
  apiKeyId: string;
  /** Null once the key is deleted. */
  apiKeyName: string | null;
  objectType: string | null;
  objectId: string | null;
  errorMessage: string | null;
};

/** The orders a list of requests can be sorted in; a leading `-` sorts descending. */
export const API_REQUEST_SORTS = ["occurredAt", "-occurredAt", "durationMs", "-durationMs"] as const;
export type ApiRequestSort = (typeof API_REQUEST_SORTS)[number];

function sortOrder(sort: ApiRequestSort): SQL[] {
  const direction = sort.startsWith("-") ? desc : asc;
  if (sort.endsWith("durationMs")) {
    // Requests that took as long stay newest first
    return [direction(apiRequests.durationMs), desc(apiRequests.occurredAt), desc(apiRequests.id)];
  }
  return [direction(apiRequests.occurredAt), direction(apiRequests.id)];
}

/** A team's recorded requests, newest first unless `sort` says otherwise. */
export async function listApiRequests(
  teamId: string,
  filters: ApiRequestFilters,
  { page, limit, sort = "-occurredAt" }: { page: number; limit: number; sort?: ApiRequestSort }
): Promise<{ requests: ApiRequestEntry[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
  const where = and(...filterConditions(teamId, filters));
  const [requests, [{ total }]] = await Promise.all([
    db
      .select(apiRequestColumns)
      .from(apiRequests)
      .leftJoin(apiKeys, eq(apiKeys.id, apiRequests.apiKeyId))
      .where(where)
      .orderBy(...sortOrder(sort))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: count() }).from(apiRequests).where(where),
  ]);
  return {
    requests,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export type ApiRequestDetail = ApiRequestEntry & {
  /** The body of a failed request, with secrets and attachments taken out, when it was kept. */
  requestBody: string | null;
  /** The size of a failed request's body as sent, in bytes, kept or not. */
  requestBodySize: number | null;
};

/** One of a team's recorded requests, by its request ID, with the body of a failed request. */
export async function getApiRequest(teamId: string, requestId: string): Promise<ApiRequestDetail | null> {
  const [request] = await db
    .select({ ...apiRequestColumns, requestBody: apiRequests.requestBody, requestBodySize: apiRequests.requestBodySize })
    .from(apiRequests)
    .leftJoin(apiKeys, eq(apiKeys.id, apiRequests.apiKeyId))
    .where(and(eq(apiRequests.teamId, teamId), eq(apiRequests.id, requestId)))
    .limit(1);
  return request ?? null;
}

/** How long the summary query may run before it gives up, so a busy team's figures can't hold a connection. */
export const API_REQUEST_SUMMARY_TIMEOUT_MS = 5_000;

export type ApiRequestSummary = {
  requests: number;
  /** Requests answered with status 400 and up. */
  errors: number;
  /** The duration 95% of the requests were answered within, in milliseconds; null without requests. */
  p95DurationMs: number | null;
};

/** The summary query ran into its time limit. */
export class ApiRequestSummaryTimeoutError extends Error {
  constructor() {
    super("The API request summary took too long to compute");
    this.name = "ApiRequestSummaryTimeoutError";
  }
}

// Postgres's `query_canceled`, which a statement timeout raises
const isStatementTimeout = (error: unknown): boolean => sqlState(error) === "57014";

/**
 * How many of a team's recorded requests match the filters, how many of them
 * failed and their 95th percentile duration. Status is not a filter here: the
 * error count is what the summary is for. The query gets its own time limit
 * and throws `ApiRequestSummaryTimeoutError` when it runs out.
 */
export async function summarizeApiRequests(
  teamId: string,
  filters: Omit<ApiRequestFilters, "status">,
  { timeoutMs = API_REQUEST_SUMMARY_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<ApiRequestSummary> {
  try {
    return await db.transaction(async (tx) => {
      // SET takes no parameters; the value is a whole number of milliseconds
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.max(1, Math.round(timeoutMs))}`));
      const [row] = await tx
        .select({
          requests: count(),
          errors: sql<number>`count(*) filter (where ${apiRequests.status} >= 400)`.mapWith(Number),
          p95DurationMs: sql<number | null>`percentile_cont(0.95) within group (order by ${apiRequests.durationMs})`,
        })
        .from(apiRequests)
        .where(and(...filterConditions(teamId, { ...filters, status: undefined })));
      return {
        requests: row.requests,
        errors: row.errors,
        p95DurationMs: row.p95DurationMs === null ? null : Math.round(Number(row.p95DurationMs)),
      };
    });
  } catch (error) {
    if (isStatementTimeout(error)) throw new ApiRequestSummaryTimeoutError();
    throw error;
  }
}

const PURGE_BATCH_SIZE = 10_000;

/** Deletes the requests older than the retention period, in batches so no single statement holds locks for long. Returns how many were deleted. */
export async function purgeExpiredApiRequests(now = new Date()): Promise<number> {
  const cutoff = subDays(now, API_REQUEST_RETENTION_DAYS);
  let deleted = 0;
  for (;;) {
    const batch = await db
      .delete(apiRequests)
      .where(
        inArray(
          apiRequests.id,
          db.select({ id: apiRequests.id }).from(apiRequests).where(lt(apiRequests.occurredAt, cutoff)).limit(PURGE_BATCH_SIZE)
        )
      )
      .returning({ id: apiRequests.id });
    deleted += batch.length;
    if (batch.length < PURGE_BATCH_SIZE) return deleted;
  }
}
