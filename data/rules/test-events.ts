import { ulid } from "ulid";
import { db } from "@recommand/db";
import { asc, getTableColumns, inArray } from "drizzle-orm";
import { ruleActionDeliveries, ruleActionDeliveryAttempts } from "../../db/schema";
import { getActionTarget } from "../../lib/rules/action-target";
import type { EventEnvelope } from "../../lib/rules/types";
import { processRuleDelivery } from "./deliveries";
import { getEventTypeDefinition, listEventTypeDefinitions } from "./events";
import { getRule, ruleDeliverySummaryColumns } from "./rules";

/** Why a rule cannot be tested; the message is meant for the user. */
export class RuleTestError extends Error {}

/** The event type a test of the rule sends: its own, or for "all events" the first that has a sample. */
function testEventDefinition(eventType: string) {
  if (eventType !== "*") {
    return getEventTypeDefinition(eventType);
  }
  return listEventTypeDefinitions().find((definition) => definition.webhook && definition.sample);
}

/**
 * Sends a sample event through each of the rule's actions now, whatever its
 * condition, and waits for the outcome. The deliveries are kept as tests: the
 * delivery log lists them, webhook health and failure counts leave them out, and
 * a failure is not retried. The event says it is a test (`test: true`), and so
 * does what each action sends.
 */
export async function sendRuleTestEvent(teamId: string, ruleId: string) {
  const rule = await getRule(teamId, ruleId);
  if (!rule) {
    return null;
  }

  const definition = testEventDefinition(rule.eventType);
  if (!definition?.sample) {
    throw new RuleTestError("There is no sample event for this rule's event type, so it cannot be tested.");
  }

  const sample = definition.sample(teamId);
  const event: EventEnvelope = {
    id: "ev_" + ulid(),
    type: definition.type,
    teamId,
    aggregateType: definition.aggregateType,
    aggregateId: sample.aggregateId,
    correlationId: null,
    idempotencyKey: "test_" + ulid(),
    payload: definition.payload.parse(sample.payload),
    createdAt: new Date().toISOString(),
    test: true,
  };

  // In flight from the start, so the worker leaves them to this call.
  const inserted = await db
    .insert(ruleActionDeliveries)
    .values(
      rule.actions.map((action, actionIndex) => ({
        ruleId: rule.id,
        actionIndex,
        actionType: action.type,
        actionVersion: action.version,
        eventId: event.id,
        eventType: event.type,
        teamId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        target: getActionTarget(action),
        isTest: true,
        idempotencyKey: event.idempotencyKey,
        payload: event,
        status: "in_flight" as const,
        lockedUntil: new Date(Date.now() + 5 * 60 * 1000),
      }))
    )
    .returning();

  await Promise.all(inserted.map((delivery) => processRuleDelivery(delivery, rule, { retry: false })));

  const ids = inserted.map((delivery) => delivery.id);
  const [deliveries, attempts] = await Promise.all([
    db
      .select(ruleDeliverySummaryColumns())
      .from(ruleActionDeliveries)
      .where(inArray(ruleActionDeliveries.id, ids))
      .orderBy(asc(ruleActionDeliveries.actionIndex)),
    (() => {
      const { teamId: _teamId, ...columns } = getTableColumns(ruleActionDeliveryAttempts);
      return db.select(columns).from(ruleActionDeliveryAttempts).where(inArray(ruleActionDeliveryAttempts.deliveryId, ids));
    })(),
  ]);

  return {
    event,
    deliveries: deliveries.map((delivery) => ({
      ...delivery,
      attempt: attempts.find((attempt) => attempt.deliveryId === delivery.id) ?? null,
    })),
  };
}
