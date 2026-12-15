import { recordApiRequest } from "@core/data/api-requests";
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

let started = false;

/**
 * Records every request made with an API key once it has been answered.
 * Requests signed in with the session cookie or an OAuth token, and requests
 * that failed authentication, are not recorded.
 */
export function startApiRequestLog() {
  if (started) return;
  started = true;

  observeApiResponses((c, info) => {
    if (c.get("authenticationMethod") !== "apiKey") return;
    const apiKey = c.get("apiKey") as { id: string; teamId: string } | null | undefined;
    if (!apiKey) return;
    const object = c.get(OBJECT_KEY) as ApiRequestObject | undefined;

    recordApiRequest({
      id: info.requestId,
      teamId: apiKey.teamId,
      apiKeyId: apiKey.id,
      occurredAt: info.startedAt,
      method: c.req.method,
      route: routePath(c),
      path: c.req.path,
      status: c.res.status,
      durationMs: info.durationMs,
      objectType: object?.type ?? null,
      objectId: object?.id ?? null,
      errorMessage: info.errorMessage,
    });
  });
}
