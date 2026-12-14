import type {
  EventFieldOperator,
  RuleDeliveryAttemptDetails,
  VersionedAction,
  VersionedCondition,
} from "../../lib/rules/types";
import type { ConditionFieldDefinition } from "./condition-fields/types";

export type RuleDto = {
  id: string;
  teamId: string;
  name: string;
  enabled: boolean;
  eventType: string;
  condition: VersionedCondition | null;
  actions: VersionedAction[];
  schemaVersion: number;
  createdAt: string;
  updatedAt: string | null;
};

export type RuleDeliveryDto = {
  id: string;
  ruleId: string;
  actionIndex: number;
  actionType: string;
  actionVersion: number;
  eventId: string;
  eventType: string;
  teamId: string;
  aggregateType: string | null;
  aggregateId: string | null;
  target: string | null;
  isTest: boolean;
  idempotencyKey: string;
  payload: unknown;
  status: "pending" | "in_flight" | "succeeded" | "failed" | "giving_up";
  attempts: number;
  retryAt: string;
  lockedUntil: string | null;
  lastError: string | null;
  lastResponseStatus: number | null;
  lastDurationMs: number | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A delivery without the event it carried, as lists return it. */
export type RuleDeliverySummaryDto = Omit<RuleDeliveryDto, "payload">;

/** A rule as the rules list returns it. */
export type RuleListItemDto = RuleDto & { lastDelivery: RuleDeliverySummaryDto | null };

export type RuleDeliveryOutcome = "succeeded" | "failed" | "pending";

export type TeamRuleDeliveryDto = RuleDeliverySummaryDto & {
  ruleName: string;
  outcome: RuleDeliveryOutcome;
};

export type RuleDeliveryAttemptDto = {
  id: string;
  deliveryId: string;
  attempt: number;
  target: string;
  succeeded: boolean;
  startedAt: string;
  durationMs: number;
  responseStatus: number | null;
  responseBody: string | null;
  responseBodyTruncated: boolean;
  error: string | null;
  details: RuleDeliveryAttemptDetails;
  createdAt: string;
};

export type RuleDeliveriesPageDto = {
  deliveries: RuleDeliveryDto[];
  pagination: {
    limit: number;
    page: number;
    total: number;
    totalPages: number;
  };
};

export type EventTypeDto = {
  type: string;
  aggregateType: string;
  conditionFields: ConditionFieldDefinition[];
  email?: {
    template: string;
    attachments?: Array<{
      key: string;
      label: string;
      description?: string;
    }>;
  };
  webhook?: {
    eventType: string;
  };
  ui?: {
    label: string;
    description?: string;
    group?: string;
  };
};

export type RuleConditionRow = {
  id: string;
  path: string;
  operator: EventFieldOperator;
  value: unknown;
};

export type RuleEditorDraft = {
  id?: string;
  name: string;
  enabled: boolean;
  eventType: string;
  conditionRows: RuleConditionRow[];
  actions: VersionedAction[];
};

/** One delivery as the delivery log opens it. */
export type TeamRuleDeliveryDetailDto = {
  delivery: RuleDeliveryDto & { ruleName: string; outcome: RuleDeliveryOutcome };
  /** For a webhook, the JSON body it posts; null for an email. */
  webhookBody: unknown;
  attempts: RuleDeliveryAttemptDto[];
};
