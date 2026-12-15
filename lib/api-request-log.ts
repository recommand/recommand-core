import { recordApiRequest, recordApiRequestWhenReady } from "@core/data/api-requests";
import { keepRequestBody, MAX_READ_BODY_BYTES } from "@core/lib/api-request-body";
import { observeApiResponses } from "@recommand/lib/request-id";
import type { Context } from "hono";
import { routePath } from "hono/route";

const OBJECT_KEY = "apiRequestObject";

type ApiRequestObject = { type: string; id: string };

/**
 * Says what the current request is about, such as the document it sent or
 * read, so its log entry can be found from that object. Has no effect on a
 * request that is not logged.
 */
export function setApiRequestObject(c: Context, type: string, id: string) {
  c.set(OBJECT_KEY, { type, id } satisfies ApiRequestObject);
}

/**
 * The body of the request, as the route read it or else as it is still
 * waiting to be read, or null when there is none to read: the route read the
 * raw request itself, or the body is too large to be worth reading.
 */
async function readBody(c: Context): Promise<string | null> {
  if (c.req.method === "GET" || c.req.method === "HEAD") return null;
  const isRead = Object.keys(c.req.bodyCache).length > 0;
  if (!isRead) {
    const length = Number(c.req.header("content-length"));
    if (!Number.isFinite(length) || length > MAX_READ_BODY_BYTES) return null;
  }
  return c.req.text().catch(() => null);
}

const queryOf = (url: string) => {
  const index = url.indexOf("?");
  return index === -1 || index === url.length - 1 ? null : url.slice(index + 1);
};

let started = false;

/**
 * Records every request made with an API key once it has been answered, with
 * its query string, and for a failed request (status 400 and up) its body as
 * `keepRequestBody` keeps it. Requests signed in with the session cookie or
 * an OAuth token, and requests that failed authentication, are not recorded.
 */
export function startApiRequestLog() {
  if (started) return;
  started = true;

  observeApiResponses((c, info) => {
    if (c.get("authenticationMethod") !== "apiKey") return;
    const apiKey = c.get("apiKey") as { id: string; teamId: string } | null | undefined;
    if (!apiKey) return;
    const object = c.get(OBJECT_KEY) as ApiRequestObject | undefined;
    const status = c.res.status;
    const entry = {
      id: info.requestId,
      teamId: apiKey.teamId,
      apiKeyId: apiKey.id,
      occurredAt: info.startedAt,
      method: c.req.method,
      route: routePath(c),
      path: c.req.path,
      query: queryOf(c.req.url),
      status,
      durationMs: info.durationMs,
      objectType: object?.type ?? null,
      objectId: object?.id ?? null,
      errorMessage: info.errorMessage,
    };
    if (status < 400) {
      recordApiRequest(entry);
      return;
    }
    const contentType = c.req.header("content-type") ?? null;
    recordApiRequestWhenReady(
      readBody(c)
        .then((text) => {
          const kept = text === null ? null : keepRequestBody(text, contentType);
          return { ...entry, requestBody: kept?.body ?? null, requestBodySize: kept?.size ?? null };
        })
        .catch((error) => {
          console.error("Could not keep the body of a failed API request", error);
          return entry;
        })
    );
  });
}
