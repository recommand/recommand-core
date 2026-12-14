import { type AuthenticatedTeamContext, type AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { type Context } from "@recommand/lib/api";
import { z } from "zod";
import "zod-openapi/extend";
import { booleanQuerySchema, paginationQuery, paginationResponse } from "../../lib/api-docs";
import {
  createRuleApiSchema,
  ruleDeliveryAttemptDetailsSchema,
  updateRuleSchema,
  type EventTypeDefinition,
} from "../../lib/rules/types";

export const ruleActionTypeSchema = z.enum(["webhook", "email"]).openapi({
  description: "What a rule does when it matches: call a webhook or send an email.",
  ref: "RuleActionType",
});

export const listRulesQuerySchema = z.object({
  eventType: z.string().optional().openapi({
    description: "Filter by exact event type.",
  }),
  actionType: ruleActionTypeSchema.optional().openapi({
    description: "Filter by action type.",
  }),
  enabled: booleanQuerySchema.optional().openapi({
    description: "Filter by enabled state.",
  }),
});

export const teamIdParamSchema = z.object({
  teamId: z.string(),
});

export const listRuleDeliveriesQuerySchema = paginationQuery({ defaultLimit: 25, maxLimit: 100 });

export const ruleDeliveryOutcomeSchema = z.enum(["succeeded", "failed", "pending"]).openapi({
  description:
    "What became of a delivery: `succeeded`, `failed` (it will be retried, or it gave up) or `pending` (not tried yet, or under way).",
  ref: "RuleDeliveryOutcome",
});

export const ruleDeliveryStatusSchema = z
  .enum(["pending", "in_flight", "succeeded", "failed", "giving_up"])
  .openapi({
    description:
      "Where a delivery stands: `pending` (waiting to be sent or retried), `in_flight` (being sent), `succeeded`, `failed` (will be retried) or `giving_up` (no more tries).",
    ref: "RuleDeliveryStatus",
  });

export const listTeamRuleDeliveriesQuerySchema = z
  .object({
    actionType: ruleActionTypeSchema.optional().openapi({ description: "Only webhook or only email deliveries." }),
    ruleId: z.string().optional().openapi({ description: "Only the deliveries of this rule." }),
    aggregateType: z.string().optional().openapi({
      description: "With `aggregateId`: only the deliveries about this thing, such as `peppol.document`.",
    }),
    aggregateId: z.string().optional().openapi({
      description: "With `aggregateType`: only the deliveries about this thing, such as a document ID.",
    }),
    outcome: ruleDeliveryOutcomeSchema.optional(),
    test: booleanQuerySchema.optional().openapi({
      description: "Only test deliveries (`true`) or only deliveries of real events (`false`).",
    }),
    cursor: z.string().optional().openapi({
      description: "Where the page starts: the `nextCursor` of the page before. Leave out for the first page.",
    }),
    limit: z.coerce.number().int().min(1).max(100).default(50).openapi({
      description: "The number of deliveries per page.",
      examples: [50],
    }),
  })
  .refine((query) => Boolean(query.aggregateType) === Boolean(query.aggregateId), {
    message: "aggregateType and aggregateId go together",
    path: ["aggregateId"],
  });

export const ruleIdParamSchema = z.object({
  id: z.string().openapi({
    description: "The rule ID.",
  }),
});

export const ruleIdParamSchemaWithTeamId = ruleIdParamSchema.extend({
  teamId: z.string(),
});

export const deliveryParamSchema = z.object({
  id: z.string().openapi({
    description: "The rule ID.",
  }),
  ruleActionDeliveryId: z.string().openapi({
    description: "The rule action delivery ID.",
  }),
});

export const deliveryParamSchemaWithTeamId = deliveryParamSchema.extend({
  teamId: z.string(),
});

export const webhookRuleActionSchema = z.object({
  config: z.object({
    secret: z.string().optional(),
    url: z.string().url(),
  }).openapi({ ref: "WebhookRuleActionConfig" }),
  type: z.literal("webhook"),
  version: z.literal(1),
}).openapi({ ref: "WebhookRuleAction" });

export const emailRuleActionSchema = z.object({
  config: z.object({
    attach: z.record(z.boolean()).optional(),
    to: z.array(z.string().email()),
  }).openapi({ ref: "EmailRuleActionConfig" }),
  type: z.literal("email"),
  version: z.literal(1),
}).openapi({ ref: "EmailRuleAction" });

export const ruleActionSchema = z.discriminatedUnion("type", [
  webhookRuleActionSchema,
  emailRuleActionSchema,
]).openapi({ ref: "RuleAction" });

/** The operators a rule applies to one field. */
export const conditionMatchSchema = z.object({
  contains: z.unknown().optional(),
  eq: z.unknown().optional(),
  exists: z.boolean().optional(),
  in: z.array(z.unknown()).optional(),
  neq: z.unknown().optional(),
  notIn: z.array(z.unknown()).optional(),
}).openapi({ ref: "ConditionMatch" });

export const versionedConditionResponseSchema = z.object({
  version: z.literal(1),
  match: z.record(conditionMatchSchema),
}).openapi({ ref: "RuleCondition" });

export const ruleResponseSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  eventType: z.string(),
  condition: versionedConditionResponseSchema.nullable(),
  actions: z.array(ruleActionSchema),
  schemaVersion: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime().nullable(),
}).openapi({ ref: "Rule" });

export const ruleDeliveryResponseSchema = z.object({
  id: z.string(),
  ruleId: z.string(),
  actionIndex: z.number().int(),
  actionType: z.string(),
  actionVersion: z.number().int(),
  eventId: z.string(),
  eventType: z.string(),
  teamId: z.string(),
  aggregateType: z.string().nullable().openapi({
    description: "What the event is about, such as `peppol.document`; null when the event did not say.",
  }),
  aggregateId: z.string().nullable().openapi({
    description: "The ID of what the event is about, such as the document ID; null when the event did not say.",
  }),
  target: z.string().nullable().openapi({
    description: "Where the delivery goes: the webhook URL or the email addresses, as its latest attempt used them.",
  }),
  isTest: z.boolean().openapi({
    description: "Sent with a sample event from \"Send test event\", not by a real event.",
  }),
  idempotencyKey: z.string(),
  payload: z.unknown(),
  status: ruleDeliveryStatusSchema,
  attempts: z.number().int(),
  retryAt: z.string().datetime(),
  lockedUntil: z.string().datetime().nullable(),
  lastError: z.string().nullable(),
  lastResponseStatus: z.number().int().nullable().openapi({
    description: "The webhook endpoint's HTTP status on the last attempt; null for an email or when the endpoint did not answer.",
  }),
  lastDurationMs: z.number().int().nullable().openapi({
    description: "How long the last attempt took, in milliseconds: until a webhook endpoint answered, or until an email was handed to the mail service.",
  }),
  processedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).openapi({ ref: "RuleDelivery" });

/** A delivery without the event it carried, as lists show it. */
export const ruleDeliverySummaryResponseSchema = ruleDeliveryResponseSchema
  .omit({ payload: true })
  .openapi({ ref: "RuleDeliverySummary" });

/** A rule as the rules list returns it: with its most recent delivery. */
export const ruleListItemResponseSchema = ruleResponseSchema
  .extend({
    lastDelivery: ruleDeliverySummaryResponseSchema.nullable().openapi({
      description: "The rule's most recent delivery, of any of its actions; null when it has none yet.",
    }),
  })
  .openapi({ ref: "RuleListItem" });

export const teamRuleDeliveryResponseSchema = ruleDeliverySummaryResponseSchema
  .extend({
    ruleName: z.string(),
    outcome: ruleDeliveryOutcomeSchema,
  })
  .openapi({ ref: "TeamRuleDelivery" });

export const teamRuleDeliveriesListResponseSchema = z.object({
  deliveries: z.array(teamRuleDeliveryResponseSchema).openapi({ description: "The deliveries on this page, newest first." }),
  nextCursor: z.string().nullable().openapi({ description: "The cursor of the next page; null on the last page." }),
});

export const ruleDeliveryAttemptResponseSchema = z.object({
  id: z.string(),
  deliveryId: z.string(),
  attempt: z.number().int().openapi({
    description: "1 for the first attempt, counting on across retries and redeliveries.",
  }),
  target: z.string().openapi({ description: "Where the attempt went: the webhook URL or the email addresses." }),
  succeeded: z.boolean(),
  startedAt: z.string().datetime(),
  durationMs: z.number().int().openapi({
    description: "Until the webhook endpoint answered with its status, or until the email was handed to the mail service.",
  }),
  responseStatus: z.number().int().nullable().openapi({
    description: "The webhook endpoint's HTTP status; null for an email or when the endpoint did not answer.",
  }),
  responseBody: z.string().nullable().openapi({
    description: "The start of the endpoint's response body, up to 4 KB.",
  }),
  responseBodyTruncated: z.boolean().openapi({
    description: "Whether the response body was longer than what is kept.",
  }),
  error: z.string().nullable(),
  details: ruleDeliveryAttemptDetailsSchema.openapi({
    description: "What the kind of action adds about the attempt. Fields may be added over time.",
    ref: "RuleDeliveryAttemptDetails",
  }),
  createdAt: z.string().datetime(),
}).openapi({ ref: "RuleDeliveryAttempt" });

export const ruleDeliveriesListResponseSchema = z.object({
  deliveries: z.array(ruleDeliveryResponseSchema),
  pagination: paginationResponse,
});

export const conditionFieldResponseSchema = z.object({
  path: z.string(),
  label: z.string(),
  valueType: z.enum(["string", "number", "boolean", "date", "string[]", "enum"]),
  operators: z.array(z.enum(["eq", "neq", "in", "notIn", "contains", "exists"])),
  enumValues: z.array(z.string()).optional(),
  enumLabels: z.record(z.string()).optional(),
  picker: z.string().optional(),
}).openapi({ ref: "ConditionField" });

export const eventTypeAttachmentSchema = z.object({
  description: z.string().optional(),
  key: z.string(),
  label: z.string(),
}).openapi({ ref: "EventTypeAttachment" });

export const eventTypeEmailSchema = z.object({
  attachments: z.array(eventTypeAttachmentSchema).optional(),
  template: z.string(),
}).openapi({ ref: "EventTypeEmail" });

export const eventTypeWebhookSchema = z.object({
  eventType: z.string(),
}).openapi({ ref: "EventTypeWebhook" });

/** How an event type is labelled and grouped in the rule builder. */
export const eventTypeDisplaySchema = z.object({
  description: z.string().optional(),
  group: z.string().optional(),
  label: z.string(),
}).openapi({ ref: "EventTypeDisplay" });

export const eventTypeResponseSchema = z.object({
  type: z.string(),
  aggregateType: z.string(),
  conditionFields: z.array(conditionFieldResponseSchema),
  email: eventTypeEmailSchema.optional(),
  webhook: eventTypeWebhookSchema.optional(),
  ui: eventTypeDisplaySchema.optional(),
}).openapi({ ref: "EventType" });

export const eventTypeParamSchema = z.object({
  type: z.string().openapi({
    description: "The event type.",
  }),
});

export const eventTypeParamSchemaWithTeamId = eventTypeParamSchema.extend({
  teamId: z.string(),
});

type SharedContext = AuthenticatedUserContext & AuthenticatedTeamContext;

export type ListRulesContext = Context<
  SharedContext,
  string,
  {
    in: {
      query: z.input<typeof listRulesQuerySchema>;
      param: z.input<typeof teamIdParamSchema>;
    };
    out: {
      query: z.infer<typeof listRulesQuerySchema>;
      param: z.infer<typeof teamIdParamSchema>;
    };
  }
>;

export type CreateRuleContext = Context<
  SharedContext,
  string,
  {
    in: {
      json: z.input<typeof createRuleApiSchema>;
      param: z.input<typeof teamIdParamSchema>;
    };
    out: {
      json: z.infer<typeof createRuleApiSchema>;
      param: z.infer<typeof teamIdParamSchema>;
    };
  }
>;

export type RuleContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof ruleIdParamSchemaWithTeamId>;
    };
    out: {
      param: z.infer<typeof ruleIdParamSchemaWithTeamId>;
    };
  }
>;

export type ListRuleDeliveriesContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof ruleIdParamSchemaWithTeamId>;
      query: z.input<typeof listRuleDeliveriesQuerySchema>;
    };
    out: {
      param: z.infer<typeof ruleIdParamSchemaWithTeamId>;
      query: z.infer<typeof listRuleDeliveriesQuerySchema>;
    };
  }
>;

export type UpdateRuleContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof ruleIdParamSchemaWithTeamId>;
      json: z.input<typeof updateRuleSchema>;
    };
    out: {
      param: z.infer<typeof ruleIdParamSchemaWithTeamId>;
      json: z.infer<typeof updateRuleSchema>;
    };
  }
>;

export type DeliveryContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof deliveryParamSchemaWithTeamId>;
    };
    out: {
      param: z.infer<typeof deliveryParamSchemaWithTeamId>;
    };
  }
>;

export type ListEventTypesContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof teamIdParamSchema>;
    };
    out: {
      param: z.infer<typeof teamIdParamSchema>;
    };
  }
>;

export type GetEventTypeContext = Context<
  SharedContext,
  string,
  {
    in: {
      param: z.input<typeof eventTypeParamSchemaWithTeamId>;
    };
    out: {
      param: z.infer<typeof eventTypeParamSchemaWithTeamId>;
    };
  }
>;

export function mapEventTypeDefinition(definition: EventTypeDefinition) {
  return {
    type: definition.type,
    aggregateType: definition.aggregateType,
    conditionFields: definition.conditionFields,
    email: definition.email
      ? {
          template: definition.email.template,
          attachments: definition.email.attachments,
        }
      : undefined,
    webhook: definition.webhook
      ? { eventType: definition.webhook.eventType }
      : undefined,
    ui: definition.ui,
  };
}
