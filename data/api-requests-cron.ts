import type { Logger } from "@recommand/lib/logger";
import { Cron } from "croner";
import { purgeExpiredApiRequests } from "./api-requests";

let initialized = false;

export const initializeApiRequestCronJobs = (logger: Logger) => {
  if (initialized || process.env.RUN_CRON !== "true") {
    return;
  }

  initialized = true;

  new Cron("20 3 * * *", { name: "api-requests.purge", protect: true }, async () => {
    try {
      const deleted = await purgeExpiredApiRequests();
      logger.info(`Purged ${deleted} expired API request log entries`);
    } catch (error) {
      logger.error(
        `Failed to purge expired API request log entries: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });
};
