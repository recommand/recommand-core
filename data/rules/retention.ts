import { db } from "@recommand/db";
import { sql } from "drizzle-orm";

/**
 * How long the attempts of rule deliveries are kept. The deliveries themselves
 * stay, with the outcome of their latest attempt; only the record of each try
 * goes. Change it here: the daily cleanup applies it to every older attempt.
 */
export const RULE_DELIVERY_ATTEMPT_RETENTION_DAYS = 90;

const DELETE_BATCH_SIZE = 5_000;

/**
 * Deletes the attempts older than the retention period, oldest first and a batch
 * at a time, so a large backlog never holds one long lock. Returns how many went.
 */
export async function pruneRuleDeliveryAttempts(
  now = new Date(),
  retentionDays = RULE_DELIVERY_ATTEMPT_RETENTION_DAYS
) {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  let deleted = 0;
  while (true) {
    const result = await db.execute(sql`
      delete from rule_action_delivery_attempts
      where id in (
        select id
        from rule_action_delivery_attempts
        where created_at < ${cutoff}
        order by created_at
        limit ${DELETE_BATCH_SIZE}
      )
    `);
    const count = result.rowCount ?? 0;
    deleted += count;
    if (count < DELETE_BATCH_SIZE) {
      return deleted;
    }
  }
}
