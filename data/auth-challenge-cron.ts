import type { Logger } from "@recommand/lib/logger";
import { Cron } from "croner";
import { deleteExpiredAuthChallenges } from "./auth-challenges";

let initialized = false;

/** Deletes the challenges nobody answered once an hour, such as those of login pages that were only opened. */
export const initializeAuthChallengeCronJobs = (logger: Logger) => {
  if (initialized || process.env.RUN_CRON !== "true") {
    return;
  }

  initialized = true;

  new Cron("20 * * * *", { name: "core.auth.expired-challenges" }, async () => {
    try {
      await deleteExpiredAuthChallenges();
    } catch (error) {
      logger.error(`Failed to delete expired authentication challenges: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
};
