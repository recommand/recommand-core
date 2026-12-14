import crypto from "node:crypto";
import { getEmailTemplate } from "@core/emails";
import { sendEmail } from "@core/lib/email";
import { eq } from "drizzle-orm";
import { db } from "@recommand/db";
import { ruleActionDeliveries, ruleActionDeliveryAttempts } from "../../db/schema";
import { getEventTypeDefinition } from "./events";
import { getReadyDeliveries, getRulesByIds, parseRuleAction } from "./rules";
import { getActionTarget } from "../../lib/rules/action-target";
import {
  eventEnvelopeSchema,
  type EventEnvelope,
  type EventTypeDefinition,
  type Rule,
  type RuleDeliveryAttemptDetails,
} from "../../lib/rules/types";
import { getTeamLanguage } from "../teams";
import { createServerT } from "../../lib/translations-server";
import { fallbackT } from "../../lib/translations";

/** How long to wait before each retry: the first after 30 seconds, the last after 2 hours. */
const retryScheduleMs = [30_000, 60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/** How often a delivery is tried before it is given up: once, then once after each retry delay. */
export const RULE_DELIVERY_MAX_ATTEMPTS = retryScheduleMs.length + 1;

function stringifyError(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/** How much of an endpoint's answer an attempt keeps: enough to read an error message. */
export const RESPONSE_BODY_LIMIT_BYTES = 4096;

/**
 * What one attempt of an action came to. Every attempt is stored from this, so a
 * new action reports through it: the shared fields, and anything of its own in
 * `details`.
 */
type ActionResult = {
  ok: boolean;
  /** The webhook endpoint's HTTP status; null for an email. */
  status: number | null;
  error: string | null;
  durationMs: number;
  responseBody?: string | null;
  responseBodyTruncated?: boolean;
  details?: RuleDeliveryAttemptDetails;
};

/**
 * The start of a response body, as text, without reading more of it than is kept.
 * Null when there is none, or when it could not be read (the status still counts).
 */
export async function readResponseBodyStart(
  response: Response,
  limit = RESPONSE_BODY_LIMIT_BYTES
): Promise<{ body: string | null; truncated: boolean }> {
  if (!response.body) {
    return { body: null, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size > limit) {
        truncated = true;
        break;
      }
    }
  } catch {
    return { body: null, truncated: false };
  } finally {
    if (truncated) {
      reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  const bytes = new Uint8Array(Math.min(size, limit));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.byteLength - offset);
    bytes.set(part, offset);
    offset += part.byteLength;
    if (offset >= bytes.byteLength) break;
  }

  // PostgreSQL text cannot hold NUL characters.
  const text = new TextDecoder().decode(bytes).replaceAll("\u0000", "");
  return { body: text.length > 0 ? text : null, truncated };
}

function shouldRetryHttpStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function buildWebhookHeaders(body: string, secret?: string, deliveryId?: string, test = false) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (deliveryId) {
    headers["X-Idempotency-Key"] = deliveryId;
  }

  // A test event says so twice: here, for a receiver that routes on headers, and
  // as `"test": true` in the body.
  if (test) {
    headers["X-Test-Event"] = "true";
  }

  if (secret) {
    headers["X-Signature"] = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
  }

  return headers;
}

function toSerializableValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((entry) => toSerializableValue(entry, seen));
  }

  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }

    seen.add(value);

    if ("toISOString" in value && typeof value.toISOString === "function") {
      try {
        const isoString = value.toISOString();
        if (typeof isoString === "string") {
          seen.delete(value);
          return isoString;
        }
      } catch {
      }
    }

    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, entryValue]) => [key, toSerializableValue(entryValue, seen)]
    );

    seen.delete(value);
    return Object.fromEntries(entries);
  }

  return String(value);
}

/**
 * The body a webhook posts for an event: the event type's projection of it, with
 * `"test": true` added for a test event.
 */
export function buildWebhookBody(
  event: EventEnvelope,
  webhook: NonNullable<EventTypeDefinition["webhook"]>
) {
  const projected = webhook.project(event);
  return toSerializableValue(event.test ? { ...projected, test: true } : projected);
}

async function handleWebhookV1(
  deliveryId: string,
  action: ReturnType<typeof parseRuleAction>,
  event: EventEnvelope
): Promise<ActionResult> {
  if (action.type !== "webhook" || action.version !== 1) {
    throw new Error("Unsupported webhook action");
  }

  const definition = getEventTypeDefinition(event.type);
  if (!definition?.webhook) {
    throw new Error(`Event type ${event.type} does not support webhook delivery`);
  }

  const body = JSON.stringify(buildWebhookBody(event, definition.webhook));
  const startedAt = performance.now();
  const response = await fetch(action.config.url, {
    method: "POST",
    headers: buildWebhookHeaders(body, action.config.secret, deliveryId, event.test === true),
    body,
    signal: AbortSignal.timeout(30_000),
  });
  // The response time is until the endpoint answers with its status, not until
  // its whole body has arrived.
  const durationMs = Math.round(performance.now() - startedAt);
  const { body: responseBody, truncated } = await readResponseBodyStart(response);

  return {
    ok: response.ok,
    status: response.status,
    error: response.ok ? null : `Webhook responded with status ${response.status}`,
    durationMs,
    responseBody,
    responseBodyTruncated: truncated,
  };
}

async function getTeamT(teamId: string) {
  // Rule emails go to addresses configured on the rule, not to a user, so the
  // team's language stands in for the recipient's.
  try {
    return await createServerT(await getTeamLanguage(teamId));
  } catch (error) {
    console.error(`Failed to resolve language for team ${teamId}:`, error);
    return fallbackT;
  }
}

/**
 * The email a test event sends. The event type's own email describes a real
 * document or company, which a sample does not have, so a test sends one email
 * for every event type: that it is a test, of which rule, and the sample event.
 */
async function handleTestEmailV1(
  action: Extract<ReturnType<typeof parseRuleAction>, { type: "email" }>,
  event: EventEnvelope,
  rule: Rule
): Promise<ActionResult> {
  const definition = getEventTypeDefinition(event.type);
  const template = await getEmailTemplate("rule-test-email");
  const props = {
    t: await getTeamT(event.teamId),
    ruleName: rule.name,
    eventLabel: definition?.ui?.label ?? event.type,
    eventName: definition?.webhook?.eventType ?? event.type,
    payload: JSON.stringify(toSerializableValue(event.payload), null, 2),
  };

  const startedAt = performance.now();
  const sent = await sendEmail({
    to: action.config.to.join(","),
    subject: template.subject(props),
    email: template.render(props),
  });
  return {
    ok: true,
    status: null,
    error: null,
    durationMs: Math.round(performance.now() - startedAt),
    details: { emailMessageId: sent.messageId },
  };
}

async function handleEmailV1(
  action: ReturnType<typeof parseRuleAction>,
  event: EventEnvelope,
  rule: Rule
): Promise<ActionResult> {
  if (action.type !== "email" || action.version !== 1) {
    throw new Error("Unsupported email action");
  }

  if (event.test) {
    return handleTestEmailV1(action, event, rule);
  }

  const definition = getEventTypeDefinition(event.type);
  if (!definition?.email) {
    throw new Error(`Event type ${event.type} does not support email delivery`);
  }

  const template = await getEmailTemplate(definition.email.template);
  const t = await getTeamT(event.teamId);
  const props = {
    event,
    teamId: event.teamId,
    type: event.type,
    t,
  };
  const enrichedProps = definition.email.buildProps
    ? {
        ...props,
        ...(await definition.email.buildProps(event)),
      }
    : props;
  const attachments = definition.email.buildAttachments
    ? await definition.email.buildAttachments(event, action.config.attach)
    : [];

  const startedAt = performance.now();
  const sent = await sendEmail({
    to: action.config.to.join(","),
    subject: template.subject(enrichedProps),
    email: template.render(enrichedProps),
    attachments,
  });

  // Handing the email to the mail service has no HTTP status of the recipient's to
  // show; the message id is what the service's later reports about it carry.
  return {
    ok: true,
    status: null,
    error: null,
    durationMs: Math.round(performance.now() - startedAt),
    details: { emailMessageId: sent.messageId },
  };
}

/**
 * Keeps one attempt and moves its delivery on, together: a delivery never shows an
 * outcome that its attempts do not explain.
 */
async function recordAttempt(
  delivery: { id: string; teamId: string },
  {
    attempt,
    target,
    startedAt,
    result,
    update,
  }: {
    attempt: number;
    target: string;
    startedAt: Date;
    result: ActionResult;
    update: Pick<
      typeof ruleActionDeliveries.$inferInsert,
      "status" | "retryAt" | "processedAt"
    >;
  }
) {
  await db.transaction(async (tx) => {
    await tx.insert(ruleActionDeliveryAttempts).values({
      deliveryId: delivery.id,
      teamId: delivery.teamId,
      attempt,
      target,
      succeeded: result.ok,
      startedAt,
      durationMs: result.durationMs,
      responseStatus: result.status,
      responseBody: result.responseBody ?? null,
      responseBodyTruncated: result.responseBodyTruncated ?? false,
      error: result.error,
      details: result.details ?? {},
    });
    await tx
      .update(ruleActionDeliveries)
      .set({
        ...update,
        attempts: attempt,
        target,
        lockedUntil: null,
        lastError: result.error,
        lastResponseStatus: result.status,
        lastDurationMs: result.durationMs,
      })
      .where(eq(ruleActionDeliveries.id, delivery.id));
  });
}

type ReadyDelivery = Awaited<ReturnType<typeof getReadyDeliveries>>[number];

/**
 * Makes one attempt at a delivery that is in flight, and records it. With
 * `retry: false` (a test event) a failure is final at once.
 */
export async function processRuleDelivery(
  delivery: ReadyDelivery,
  rule: Rule | undefined,
  { retry = true }: { retry?: boolean } = {}
) {
  const event = eventEnvelopeSchema.parse(delivery.payload);

  if (!rule) {
    await db
      .update(ruleActionDeliveries)
      .set({
        status: "giving_up",
        lastError: "Rule was unavailable when this delivery was processed",
        processedAt: new Date(),
        lockedUntil: null,
      })
      .where(eq(ruleActionDeliveries.id, delivery.id));
    return;
  }

  const action = parseRuleAction(rule.actions[delivery.actionIndex]);
  const attempt = delivery.attempts + 1;
  const target = getActionTarget(action);
  const startedAt = new Date();
  const retryDelay = retryScheduleMs[Math.min(delivery.attempts, retryScheduleMs.length - 1)];

  try {
    const result =
      action.type === "webhook"
        ? await handleWebhookV1(delivery.id, action, event)
        : await handleEmailV1(action, event, rule);

    const shouldRetry =
      retry && !result.ok && result.status !== null && shouldRetryHttpStatus(result.status);
    const nextStatus = result.ok
      ? "succeeded"
      : !shouldRetry || attempt >= RULE_DELIVERY_MAX_ATTEMPTS
        ? "giving_up"
        : "failed";

    await recordAttempt(delivery, {
      attempt,
      target,
      startedAt,
      result,
      update: {
        status: nextStatus,
        retryAt: nextStatus === "failed" ? new Date(Date.now() + retryDelay) : undefined,
        processedAt: nextStatus === "failed" ? null : new Date(),
      },
    });
  } catch (error) {
    const nextStatus = !retry || attempt >= RULE_DELIVERY_MAX_ATTEMPTS ? "giving_up" : "failed";

    await recordAttempt(delivery, {
      attempt,
      target,
      startedAt,
      result: {
        ok: false,
        status: null,
        error: stringifyError(error),
        durationMs: Date.now() - startedAt.getTime(),
      },
      update: {
        status: nextStatus,
        retryAt: new Date(Date.now() + retryDelay),
        processedAt: nextStatus === "giving_up" ? new Date() : null,
      },
    });
  }
}

export async function processRuleDeliveries(limit = 50) {
  const deliveries = await getReadyDeliveries(limit);
  if (deliveries.length === 0) {
    return 0;
  }

  const rulesById = await getRulesByIds(deliveries.map((delivery) => delivery.ruleId));
  for (const delivery of deliveries) {
    await processRuleDelivery(delivery, rulesById.get(delivery.ruleId));
  }

  return deliveries.length;
}
