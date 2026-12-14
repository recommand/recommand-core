import { db } from "@recommand/db";
import { sql } from "drizzle-orm";

/**
 * Whether a team's webhooks reach their endpoints. A webhook is one webhook action
 * of an enabled rule; it is failing when its most recent delivery failed, whether
 * that delivery will still be retried (`failed`) or not (`giving_up`). Test
 * deliveries ("Send test event") do not count.
 */

export type FailingWebhook = {
  ruleId: string;
  ruleName: string;
  actionIndex: number;
  url: string;
  /** The first failure since the last successful delivery, or since the first delivery. */
  failingSince: Date;
  /** The endpoint's HTTP status on the last attempt, null when it gave no answer. */
  lastResponseStatus: number | null;
  lastError: string | null;
};

export type WebhookHealth = {
  /** The webhook actions of the team's enabled rules. */
  webhooks: number;
  failing: FailingWebhook[];
};

type WebhookHealthRow = {
  rule_id: string;
  rule_name: string;
  action_index: number;
  url: string;
  latest_status: string | null;
  failing_since: Date | string | null;
  last_response_status: number | null;
  last_error: string | null;
};

export async function getWebhookHealth(teamId: string): Promise<WebhookHealth> {
  // Every lookup of deliveries goes through one action's deliveries, newest first
  // (rule_action_deliveries_action_created_idx).
  const result = await db.execute<WebhookHealthRow>(sql`
    with webhooks as (
      select
        rules.id as rule_id,
        rules.name as rule_name,
        (action.position - 1)::int as action_index,
        action.value -> 'config' ->> 'url' as url
      from rules
      cross join lateral jsonb_array_elements(rules.actions) with ordinality as action(value, position)
      where rules.team_id = ${teamId}
        and rules.enabled
        and action.value ->> 'type' = 'webhook'
    )
    select
      webhooks.*,
      latest.status as latest_status,
      latest.last_response_status,
      latest.last_error,
      (
        select min(failure.created_at)
        from rule_action_deliveries failure
        where failure.rule_id = webhooks.rule_id
          and failure.action_index = webhooks.action_index
          and failure.status in ('failed', 'giving_up')
          and not failure.is_test
          and failure.created_at > coalesce(
            (
              select max(success.created_at)
              from rule_action_deliveries success
              where success.rule_id = webhooks.rule_id
                and success.action_index = webhooks.action_index
                and success.status = 'succeeded'
                and not success.is_test
            ),
            '-infinity'
          )
      ) as failing_since
    from webhooks
    left join lateral (
      select status, last_response_status, last_error
      from rule_action_deliveries delivery
      where delivery.rule_id = webhooks.rule_id
        and delivery.action_index = webhooks.action_index
        and delivery.status in ('succeeded', 'failed', 'giving_up')
        and not delivery.is_test
      order by delivery.created_at desc
      limit 1
    ) latest on true
    order by webhooks.rule_name, webhooks.action_index
  `);

  const rows = result.rows;
  return {
    webhooks: rows.length,
    failing: rows
      .filter((row) => row.latest_status === "failed" || row.latest_status === "giving_up")
      .map((row) => ({
        ruleId: row.rule_id,
        ruleName: row.rule_name,
        actionIndex: row.action_index,
        url: row.url,
        failingSince: new Date(row.failing_since ?? Date.now()),
        lastResponseStatus: row.last_response_status,
        lastError: row.last_error,
      })),
  };
}
