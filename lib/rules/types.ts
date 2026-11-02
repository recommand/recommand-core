import { z } from "zod";
import "zod-openapi/extend";

export const conditionOperatorSchema = z.object({
  eq: z.unknown().optional(),
  neq: z.unknown().optional(),
  in: z.array(z.unknown()).optional(),
  notIn: z.array(z.unknown()).optional(),
  contains: z.unknown().optional(),
  exists: z.boolean().optional(),
  gt: z.union([z.number(), z.string()]).optional(),
  gte: z.union([z.number(), z.string()]).optional(),
  lt: z.union([z.number(), z.string()]).optional(),
  lte: z.union([z.number(), z.string()]).optional(),
  includes: z.string().min(1).optional(),
}).refine(
  (value) =>
    value.eq !== undefined ||
    value.neq !== undefined ||
    value.in !== undefined ||
    value.notIn !== undefined ||
    value.contains !== undefined ||
    value.exists !== undefined ||
    value.gt !== undefined ||
    value.gte !== undefined ||
    value.lt !== undefined ||
    value.lte !== undefined ||
    value.includes !== undefined,
  "At least one operator is required"
).openapi({ ref: "ConditionMatchInput" });

export const versionedConditionSchema = z.object({
  version: z.literal(1),
  match: z.record(conditionOperatorSchema),
}).openapi({ ref: "RuleConditionInput" });

export const webhookActionConfigSchema = z.object({
  url: z.string().url(),
  secret: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(1).optional()
  ),
}).openapi({ ref: "WebhookRuleActionConfigInput" });

export const emailActionConfigSchema = z.object({
  to: z.array(z.string().email()).min(1),
  attach: z.record(z.boolean()).optional(),
}).openapi({ ref: "EmailRuleActionConfigInput" });

export const versionedActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("webhook"),
    version: z.literal(1),
    config: webhookActionConfigSchema,
  }).openapi({ ref: "WebhookRuleActionInput" }),
  z.object({
    type: z.literal("email"),
    version: z.literal(1),
    config: emailActionConfigSchema,
  }).openapi({ ref: "EmailRuleActionInput" }),
]).openapi({ ref: "RuleActionInput" });

export const ruleSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  name: z.string().min(1),
  enabled: z.boolean(),
  eventType: z.string().min(1),
  condition: versionedConditionSchema.nullable(),
  actions: z.array(versionedActionSchema).min(1),
  schemaVersion: z.literal(1),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date().nullable(),
});

export const createRuleSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  enabled: z.boolean().optional(),
  eventType: z.string().min(1),
  condition: versionedConditionSchema.nullish(),
  actions: z.array(versionedActionSchema).min(1),
});

export const createRuleApiSchema = createRuleSchema.omit({
  id: true,
});

export const updateRuleSchema = createRuleSchema.partial().extend({
  enabled: z.boolean().optional(),
});

/**
 * Envelope shape this build emits. Bump only when a field is renamed, removed,
 * or changes meaning; adding an optional field keeps the version. Payload
 * contracts are versioned separately, in the event type string.
 */
export const EVENT_ENVELOPE_VERSION = 1;

export const eventEnvelopeSchema = z.object({
  envelopeVersion: z
    .number()
    .int()
    .positive()
    .default(EVENT_ENVELOPE_VERSION),
  id: z.string(),
  type: z.string(),
  teamId: z.string(),
  streamId: z.string().optional().default(""),
  seq: z.number().int().nonnegative().optional(),
  aggregateType: z.string(),
  aggregateId: z.string(),
  correlationId: z.string().nullable(),
  idempotencyKey: z.string(),
  payload: z.unknown(),
  /**
   * Point-in-time snapshot captured at publish time, embedded when it is small
   * enough for the wire. Exactly one of `data` and `dataRef` is set for events
   * that carry a snapshot; neither is set for events without one.
   */
  data: z.unknown().optional(),
  /**
   * API path that serves the snapshot when it is too large to embed. Fetch it
   * through the consumer's EventSourceClient; the object is immutable, so the
   * fetch is safely retryable and never returns mutated state.
   */
  dataRef: z.string().optional(),
  createdAt: z.string(),
});

export type VersionedCondition = z.infer<typeof versionedConditionSchema>;
export type VersionedAction = z.infer<typeof versionedActionSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

/** Older envelopes are readable; a newer one is not. */
export function isSupportedEventEnvelopeVersion(version: number) {
  return version <= EVENT_ENVELOPE_VERSION;
}

export type EventFieldOperator =
  | "eq"
  | "neq"
  | "in"
  | "notIn"
  | "contains"
  | "exists"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "includes";

export type EventFieldValueType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "string[]"
  | "enum";

export type EventTypeDefinition = {
  type: string;
  aggregateType: string;
  payload: z.ZodTypeAny;
  /**
   * Schema for the point-in-time snapshot stored alongside the event. Event
   * types that declare it must pass `data` to publishEvent; types without it
   * publish metadata-only events (the payload is then the whole fact).
   */
  dataSchema?: z.ZodTypeAny;
  conditionFields: Array<{
    path: string;
    label: string;
    valueType: EventFieldValueType;
    operators: EventFieldOperator[];
    enumValues?: string[];
    /**
     * English display labels for `enumValues`, keyed by value. The values
     * themselves are code identifiers ("creditNote"), so they are not usable as
     * translation keys — the editor translates these labels instead and falls
     * back to the raw value when a label is missing.
     */
    enumLabels?: Record<string, string>;
    picker?: string;
  }>;
  webhook?: {
    eventType: string;
    project: (event: EventEnvelope) => Record<string, unknown>;
  };
  email?: {
    template: string;
    attachments?: Array<{
      key: string;
      label: string;
      description?: string;
    }>;
    buildProps?: (event: EventEnvelope) => Promise<object>;
    buildAttachments?: (
      event: EventEnvelope,
      attach: z.infer<typeof emailActionConfigSchema>["attach"]
    ) => Promise<Array<{
      Content: string;
      ContentID: string | null;
      ContentType: string;
      Name: string;
    }>>;
  };
  ui?: {
    label: string;
    description?: string;
    group?: string;
  };
};
