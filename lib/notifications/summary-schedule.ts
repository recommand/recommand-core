import { Cron } from "croner";

export const SUMMARY_FREQUENCIES = ["weekdays", "weekly"] as const;

export type SummaryFrequency = (typeof SUMMARY_FREQUENCIES)[number];

export type SummarySchedule = {
  frequency: SummaryFrequency;
  /** 1 is Monday and 7 is Sunday. Only used when the frequency is weekly. */
  weekday: number;
  hour: number;
  /** An IANA time zone, such as `Europe/Brussels`. */
  timeZone: string;
};

/** What a user sets for one of their summaries. */
export type SummarySettings = SummarySchedule & { name: string };

export const MAX_SUMMARIES = 10;
export const MAX_SUMMARY_NAME_LENGTH = 40;

/** The first moment after `after` at which the schedule sends a summary, by the clock of its time zone. */
export function nextSummaryAt({ frequency, hour, timeZone, weekday }: SummarySchedule, after: Date): Date {
  const days = frequency === "weekly" ? weekday : "1-5";
  return new Cron(`0 ${hour} * * ${days}`, { paused: true, timezone: timeZone }).nextRun(after)!;
}

export function isTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}
