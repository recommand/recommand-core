import { and, desc, eq, getTableColumns, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "@recommand/db";
import { ruleActionDeliveries, rules } from "../../db/schema";
import { eventEnvelopeSchema } from "../../lib/rules/types";
import { buildWebhookBody } from "./deliveries";
import { getEventTypeDefinition } from "./events";
import { listRuleDeliveryAttempts, ruleDeliverySummaryColumns, type RuleDeliverySummary } from "./rules";

/**
 * A team's rule deliveries in one list, newest first, for a delivery log. Pages
 * are cut by keyset (created_at, id) rather than by offset, so the hundredth page
 * of a long history costs what the first does.
 */

export const ruleDeliveryOutcomes = ["succeeded", "failed", "pending"] as const;

/** What became of a delivery, in fewer words than its status. */
export type RuleDeliveryOutcome = (typeof ruleDeliveryOutcomes)[number];

const statusesByOutcome = {
  succeeded: ["succeeded"],
  // Failed counts both a delivery that will be retried and one that gave up.
  failed: ["failed", "giving_up"],
  pending: ["pending", "in_flight"],
} as const satisfies Record<RuleDeliveryOutcome, readonly RuleDeliverySummary["status"][]>;

export function getRuleDeliveryOutcome(status: RuleDeliverySummary["status"]): RuleDeliveryOutcome {
  for (const outcome of ruleDeliveryOutcomes) {
    if ((statusesByOutcome[outcome] as readonly string[]).includes(status)) {
      return outcome;
    }
  }
  return "pending";
}

export function ruleDeliveryStatusesFor(outcome: RuleDeliveryOutcome) {
  return [...statusesByOutcome[outcome]];
}

/**
 * Where a page ends: the last row's creation time and its id. The time is text in
 * UTC with microseconds ("2026-12-14T15:53:28.123456"), the database's full
 * precision, which a JavaScript date would cut to milliseconds. Its fixed width
 * makes it sort as text, so lists from several tables merge on it.
 */
export type DeliveryCursor = { createdAt: string; id: string };

const CURSOR_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;

/** A creation time column as a cursor's time. */
export function cursorTime(column: AnyColumn): SQL<string> {
  return sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`;
}

/** The rows that come after the cursor, newest first. */
export function afterCursor(createdAt: AnyColumn, id: AnyColumn, cursor: DeliveryCursor): SQL {
  return sql`(${createdAt}, ${id}) < (${cursor.createdAt}::timestamp at time zone 'UTC', ${cursor.id})`;
}

/** Orders deliveries from any list the way every page is cut: newest first. */
export function compareByCursor(left: { cursor: DeliveryCursor }, right: { cursor: DeliveryCursor }) {
  if (left.cursor.createdAt !== right.cursor.createdAt) {
    return left.cursor.createdAt < right.cursor.createdAt ? 1 : -1;
  }
  return left.cursor.id < right.cursor.id ? 1 : left.cursor.id > right.cursor.id ? -1 : 0;
}

export function encodeDeliveryCursor(cursor: DeliveryCursor) {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id])).toString("base64url");
}

/** The cursor in an opaque string, or null when the string is not one. */
export function decodeDeliveryCursor(value: string): DeliveryCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf-8"));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      CURSOR_TIME_PATTERN.test(parsed[0])
    ) {
      return { createdAt: parsed[0], id: parsed[1] };
    }
  } catch {
  }
  return null;
}

export type TeamRuleDeliveriesFilter = {
  actionType?: "webhook" | "email";
  ruleId?: string;
  /** The deliveries about one thing, such as one document. */
  aggregate?: { type: string; id: string };
  outcome?: RuleDeliveryOutcome;
  /** Only deliveries created at or after this time. */
  since?: Date;
  /** Only test deliveries (true) or only real ones (false); both when left out. */
  test?: boolean;
};

export type TeamRuleDelivery = RuleDeliverySummary & {
  ruleName: string;
  outcome: RuleDeliveryOutcome;
  /** This row as the cursor of a page that ends with it. */
  cursor: DeliveryCursor;
};

function filterConditions(teamId: string, filter: TeamRuleDeliveriesFilter): SQL[] {
  const conditions: SQL[] = [eq(ruleActionDeliveries.teamId, teamId)];
  if (filter.actionType) conditions.push(eq(ruleActionDeliveries.actionType, filter.actionType));
  if (filter.ruleId) conditions.push(eq(ruleActionDeliveries.ruleId, filter.ruleId));
  if (filter.aggregate) {
    conditions.push(eq(ruleActionDeliveries.aggregateType, filter.aggregate.type));
    conditions.push(eq(ruleActionDeliveries.aggregateId, filter.aggregate.id));
  }
  if (filter.outcome) {
    conditions.push(inArray(ruleActionDeliveries.status, ruleDeliveryStatusesFor(filter.outcome)));
  }
  if (filter.test !== undefined) {
    conditions.push(eq(ruleActionDeliveries.isTest, filter.test));
  }
  if (filter.since) {
    conditions.push(sql`${ruleActionDeliveries.createdAt} >= ${filter.since}`);
  }
  return conditions;
}

export async function listTeamRuleDeliveries(
  teamId: string,
  filter: TeamRuleDeliveriesFilter,
  { before, limit }: { before?: DeliveryCursor | null; limit: number }
): Promise<{ deliveries: TeamRuleDelivery[]; nextCursor: DeliveryCursor | null }> {
  const conditions = filterConditions(teamId, filter);
  if (before) {
    conditions.push(afterCursor(ruleActionDeliveries.createdAt, ruleActionDeliveries.id, before));
  }

  // One row more than the page, to tell whether another page follows.
  const rows = await db
    .select({
      ...ruleDeliverySummaryColumns(),
      ruleName: rules.name,
      cursorCreatedAt: cursorTime(ruleActionDeliveries.createdAt),
    })
    .from(ruleActionDeliveries)
    .innerJoin(rules, eq(rules.id, ruleActionDeliveries.ruleId))
    .where(and(...conditions))
    .orderBy(desc(ruleActionDeliveries.createdAt), desc(ruleActionDeliveries.id))
    .limit(limit + 1);

  const deliveries = rows.slice(0, limit).map(({ cursorCreatedAt, ...row }) => ({
    ...row,
    outcome: getRuleDeliveryOutcome(row.status),
    cursor: { createdAt: cursorCreatedAt, id: row.id },
  }));
  return {
    deliveries,
    nextCursor: rows.length > limit ? deliveries[deliveries.length - 1].cursor : null,
  };
}

/** How many of a team's deliveries match, such as those that failed this month. */
export async function countTeamRuleDeliveries(teamId: string, filter: TeamRuleDeliveriesFilter) {
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ruleActionDeliveries)
    .where(and(...filterConditions(teamId, filter)));
  return count;
}

/**
 * One delivery of the team with all a delivery log shows of it: the event it
 * carried, the body a webhook posts for it, and every attempt kept.
 */
export async function getTeamRuleDelivery(teamId: string, deliveryId: string) {
  const [row] = await db
    .select({ ...getTableColumns(ruleActionDeliveries), ruleName: rules.name })
    .from(ruleActionDeliveries)
    .innerJoin(rules, eq(rules.id, ruleActionDeliveries.ruleId))
    .where(and(eq(ruleActionDeliveries.teamId, teamId), eq(ruleActionDeliveries.id, deliveryId)))
    .limit(1);
  if (!row) {
    return null;
  }

  const attempts = (await listRuleDeliveryAttempts(teamId, row.ruleId, row.id)) ?? [];
  const event = eventEnvelopeSchema.safeParse(row.payload);
  const webhook = getEventTypeDefinition(row.eventType)?.webhook;
  let webhookBody: unknown = null;
  if (row.actionType === "webhook" && webhook && event.success) {
    try {
      webhookBody = buildWebhookBody(event.data, webhook);
    } catch {
      webhookBody = null;
    }
  }

  return {
    delivery: { ...row, outcome: getRuleDeliveryOutcome(row.status) },
    webhookBody,
    attempts,
  };
}
