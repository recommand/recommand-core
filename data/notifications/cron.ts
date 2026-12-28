import { Cron } from "croner";
import type { Logger } from "@recommand/lib/logger";
import { processNotificationDeliveries } from "./deliveries";
import { processNotificationSummaries } from "./summary-deliveries";

let initialized = false;

export function initializeNotificationCronJobs(logger: Logger) {
  if (initialized || process.env.RUN_CRON !== "true") {
    return;
  }
  initialized = true;

  const schedule = (pattern: string, name: "deliveries" | "summaries", process: () => Promise<unknown>) => {
    const run = async () => {
      try {
        await process();
      } catch (error) {
        logger.error(`Failed to process notification ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    new Cron(pattern, { name: `notifications.${name}`, protect: true }, run);
    void run();
  };
  // Every 10 seconds
  schedule("*/10 * * * * *", "deliveries", () => processNotificationDeliveries());
  // Every minute
  schedule("* * * * *", "summaries", () => processNotificationSummaries());
}
