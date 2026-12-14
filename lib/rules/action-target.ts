import type { VersionedAction } from "./types";

/** Where an action delivers: the webhook's URL, or the email addresses. */
export function getActionTarget(action: VersionedAction): string {
  return action.type === "webhook" ? action.config.url : action.config.to.join(", ");
}
