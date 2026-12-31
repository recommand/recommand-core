import { formatWeekday } from "@core/lib/date-format";
import type { TranslationFunction } from "@core/lib/translations";
import type { SummaryFrequency, SummarySchedule, SummarySettings } from "./summary-schedule";

const nameForFrequency = (frequency: SummaryFrequency, t: TranslationFunction) =>
  frequency === "weekly" ? t`Weekly` : t`Daily`;

/** The name a new summary gets, which none of the user's `others` has. */
export function defaultSummaryName(frequency: SummaryFrequency, others: { name: string }[], t: TranslationFunction) {
  let name = nameForFrequency(frequency, t);
  for (let number = others.length + 1; others.some((other) => other.name === name); number++) {
    name = t`Summary ${number}`;
  }
  return name;
}

/** What a new summary starts with. After a first one, most likely the other kind of schedule. */
export function defaultSummarySettings(others: SummarySettings[], t: TranslationFunction): SummarySettings {
  const frequency = others.length > 0 && others.every((other) => other.frequency === "weekly") ? "weekdays" : "weekly";
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return { frequency, hour: 8, name: defaultSummaryName(frequency, others, t), timeZone, weekday: 1 };
}

/** The name after a change of frequency. "Weekly" does not stay the name of one that comes every weekday. */
export const renameForFrequency = (
  summary: { frequency: SummaryFrequency; name: string },
  frequency: SummaryFrequency,
  others: { name: string }[],
  t: TranslationFunction
) => (summary.name === nameForFrequency(summary.frequency, t) ? defaultSummaryName(frequency, others, t) : summary.name);

export const formatSummaryHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** When a summary comes, such as "Every Monday at 08:00". */
export function describeSummarySchedule(
  { frequency, hour, weekday }: SummarySchedule,
  t: TranslationFunction,
  language: string
) {
  return frequency === "weekly"
    ? t`Every ${formatWeekday(weekday, language)} at ${formatSummaryHour(hour)}`
    : t`Every weekday at ${formatSummaryHour(hour)}`;
}
