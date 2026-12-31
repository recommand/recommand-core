import { rateLimitBuckets } from "@core/db/schema";
import { db } from "@recommand/db";
import { zodResolver } from "@recommand/lib/zod-validator";
import { and, gt, inArray, lt, sql } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash } from "node:crypto";
import { z } from "zod";
import "zod-openapi/extend";

export type RateLimit = {
  // Who the limit counts per, such as the client's address; `null` counts all requests together
  key: (c: Context) => string | null;
  limit: number;
  name: string;
  // Whether clients are told about the limit; one shared by everyone would tell them the server's capacity
  published?: boolean;
  windowMs: number;
};

// What's left of a limit after counting a request; below zero when the request went over
type Usage = { expiresAt: Date; limit: RateLimit; remaining: number };

// Windows that have passed only take up space, so each instance clears them at
// most this often instead of on every request
const CLEANUP_INTERVAL_MS = 60 * 1_000;
let lastCleanupAt = 0;

const secondsUntil = (date: Date, now: number) => Math.ceil((date.getTime() - now) / 1_000);

const publishedLimits = (limits: RateLimit[]) => limits.filter(({ published }) => published !== false);

// The `RateLimit-Policy` field value: each limit by name, with its quota and its window in seconds
const formatPolicy = (limits: RateLimit[]) =>
  publishedLimits(limits)
    .map(({ limit, name, windowMs }) => `"${name}";q=${limit};w=${windowMs / 1_000}`)
    .join(", ");

// A list of the Structured Field items `"<name>";<a>=<integer>;<b>=<integer>`,
// separated by `, `: the shape of both fields' values as `rateLimit` writes them
const fieldListPattern = (a: string, b: string) => {
  const item = `"[^"]+";${a}=\\d+;${b}=\\d+`;

  return new RegExp(`^${item}(, ${item})*$`);
};

export const rateLimitHeaderSchema = z
  .string()
  .regex(fieldListPattern("a", "w"))
  .openapi({
    description:
      "Per limit in `RateLimit-Policy`, the requests left (`a`) and the seconds until its window ends (`w`), as in draft-ietf-httpapi-ratelimit-headers-12. The draft may still change before it's published as an RFC; `Retry-After` on a `429` is the stable signal to rely on.",
    ref: "RateLimitHeader",
  });

export const rateLimitPolicyHeaderSchema = z
  .string()
  .regex(fieldListPattern("q", "w"))
  .openapi({
    description:
      "The limits the request counts against, each by name with its quota (`q`) and its window in seconds (`w`), as in draft-ietf-httpapi-ratelimit-headers-12. The draft may still change before it's published as an RFC; `Retry-After` on a `429` is the stable signal to rely on.",
    ref: "RateLimitPolicyHeader",
  });

const retryAfterHeaderSchema = z.number().int().min(1).openapi({
  description: "How many seconds to wait before trying again: until the window of the limit that was reached ends (RFC 9110, section 10.2.3).",
  ref: "RetryAfterHeader",
});

const windowStartAt = (limit: RateLimit, now: number) => Math.floor(now / limit.windowMs) * limit.windowMs;

const bucketKey = (c: Context, limit: RateLimit, windowStart: number) =>
  createHash("sha256")
    .update(`${limit.name}:${limit.key(c) ?? "*"}:${windowStart}`)
    .digest("base64url");

// Counts the request in the limit's current window
const consume = async (c: Context, limit: RateLimit, now: number): Promise<Usage> => {
  const windowStart = windowStartAt(limit, now);
  const expiresAt = new Date(windowStart + limit.windowMs);
  const key = bucketKey(c, limit, windowStart);
  const [bucket] = await db
    .insert(rateLimitBuckets)
    .values({ count: 1, expiresAt, key })
    .onConflictDoUpdate({ set: { count: sql`${rateLimitBuckets.count} + 1` }, target: rateLimitBuckets.key })
    .returning({ count: rateLimitBuckets.count });

  return { expiresAt, limit, remaining: limit.limit - bucket.count };
};

/**
 * Counts a request against each limit in turn, in fixed time windows, and stops at
 * the first one it goes over: a refused request doesn't count against the limits
 * after it, so put the narrower ones first, and one client can't use up a shared
 * limit for everyone. The counts live in the database, so every instance of the
 * app shares them.
 */
export const consumeRateLimits = async (c: Context, limits: RateLimit[], now = Date.now()): Promise<Usage[]> => {
  const usages = await limits.reduce<Promise<Usage[]>>(async (previous, limit) => {
    const counted = await previous;
    if ((counted.at(-1)?.remaining ?? 0) >= 0) {
      counted.push(await consume(c, limit, now));
    }

    return counted;
  }, Promise.resolve([]));
  if (now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    // A failed cleanup only leaves old windows for the next one, so it never fails the request
    await db
      .delete(rateLimitBuckets)
      .where(lt(rateLimitBuckets.expiresAt, new Date(now)))
      .catch((error) => console.error("Failed to clear expired rate limit buckets", error));
  }

  return usages;
};

/** Takes back a request that was counted against these limits, for one that turns out not to count, such as a right password. */
export const refundRateLimits = async (c: Context, limits: RateLimit[], now = Date.now()): Promise<void> => {
  const keys = limits.map((limit) => bucketKey(c, limit, windowStartAt(limit, now)));
  await db
    .update(rateLimitBuckets)
    .set({ count: sql`${rateLimitBuckets.count} - 1` })
    .where(and(inArray(rateLimitBuckets.key, keys), gt(rateLimitBuckets.count, 0)));
};

/**
 * Documents the headers `rateLimit` sends with these limits on the described
 * responses: the `RateLimit-Policy` and `RateLimit` fields, and `Retry-After` on
 * a `429`. Their schemas are shared; the examples are the limits' own.
 */
export const withRateLimitHeaders = <Responses extends Record<number, object>>(limits: RateLimit[], responses: Responses): Responses => {
  const published = publishedLimits(limits);
  const [first = limits[0]] = published;
  const headers = {
    RateLimit: {
      example: published.map(({ limit, name, windowMs }) => `"${name}";a=${limit - 1};w=${windowMs / 1_000}`).join(", "),
      schema: zodResolver(rateLimitHeaderSchema),
    },
    "RateLimit-Policy": { example: formatPolicy(limits), schema: zodResolver(rateLimitPolicyHeaderSchema) },
  };
  const retryAfter = { example: first.windowMs / 1_000, schema: zodResolver(retryAfterHeaderSchema) };

  return Object.fromEntries(
    Object.entries(responses).map(([status, response]: [string, { headers?: object }]) => [
      status,
      {
        ...response,
        headers: { ...response.headers, ...headers, ...(status === "429" ? { "Retry-After": retryAfter } : {}) },
      },
    ])
  ) as Responses;
};

/**
 * Tells the client the published limits and what's left of them, in the
 * `RateLimit-Policy` and `RateLimit` fields of draft-ietf-httpapi-ratelimit-headers-12,
 * and answers `429 Too Many Requests` once any of the limits is reached, with the
 * body, or what it returns for a response that depends on the request. That answer
 * is never stored, as the token endpoint requires of all its responses.
 *
 * The draft may still change before it's published as an RFC, so clients should
 * rely on `Retry-After` on a `429` (RFC 9110, section 10.2.3), which is stable.
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After
 * @see https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
 * @see https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-12#section-2
 * @see https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-12#section-3
 */
export const rateLimit = <Body extends Record<string, unknown>>(
  limits: RateLimit[],
  body: Body | ((c: Context) => Body)
) => {
  const policy = formatPolicy(limits);

  return createMiddleware(async (c, next) => {
    const now = Date.now();
    const usages = await consumeRateLimits(c, limits, now);
    const published = usages.filter(({ limit }) => limit.published !== false);
    if (policy) {
      c.header("RateLimit-Policy", policy);
    }

    if (published.length > 0) {
      // Should a later draft rename a parameter, send the old and the new one side by side, since a
      // Structured Field recipient ignores parameters it doesn't know, until a major version drops the old one
      const left = published.map(({ expiresAt, limit, remaining }) => `"${limit.name}";a=${Math.max(remaining, 0)};w=${secondsUntil(expiresAt, now)}`);
      c.header("RateLimit", left.join(", "));
    }

    const exceeded = usages.find(({ remaining }) => remaining < 0);
    if (exceeded) {
      c.header("Cache-Control", "no-store");
      c.header("Retry-After", String(secondsUntil(exceeded.expiresAt, now)));

      return c.json(typeof body === "function" ? body(c) : body, 429);
    }

    await next();
  });
};
