import { FormDialog } from "@core/components/form-dialog";
import { FormField } from "@core/components/form-section";
import { Combobox } from "@core/components/ui/combobox";
import { Input } from "@core/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@core/components/ui/select";
import type { OwnSummary } from "@core/hooks/use-notification-summaries";
import { useTranslation } from "@core/hooks/use-translation";
import { formatDate, formatWeekday } from "@core/lib/date-format";
import { languageName } from "@core/lib/languages";
import {
  MAX_SUMMARY_NAME_LENGTH,
  nextSummaryAt,
  type SummaryFrequency,
  type SummarySettings,
} from "@core/lib/notifications/summary-schedule";
import { defaultSummarySettings, formatSummaryHour, renameForFrequency } from "@core/lib/notifications/summary-text";
import { useId, useState } from "react";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const TIME_ZONES = Intl.supportedValuesOf("timeZone");

/**
 * The name and schedule of a summary, or of a new one when `summary` is null.
 * It keeps what it opened with, so give it another `key` for another summary.
 */
export function SummaryDialog({
  isOpen,
  onOpenChange,
  onSave,
  summaries,
  summary,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** Shows the reason when it throws. */
  onSave: (settings: SummarySettings) => Promise<unknown>;
  /** All of the user's, to suggest a name that is still free. */
  summaries: OwnSummary[];
  summary: OwnSummary | null;
}) {
  const { t, language } = useTranslation();
  const id = useId();
  const others = summaries.filter((other) => other.id !== summary?.id);
  const [settings, setSettings] = useState<SummarySettings>(() => summary ?? defaultSummarySettings(others, t));
  const { frequency, hour, name, timeZone, weekday } = settings;
  const change = (changed: Partial<SummarySettings>) => setSettings((current) => ({ ...current, ...changed }));
  // A zone the browser knows by another name is still the one that was chosen
  const timeZones = TIME_ZONES.includes(timeZone) ? TIME_ZONES : [timeZone, ...TIME_ZONES];
  const next = formatDate(nextSummaryAt(settings, new Date()), "upcoming", language, { timeZone });

  return (
    <FormDialog
      canSubmit={name.trim() !== ""}
      description={summary ? undefined : t`Once it is added, choose its topics in the list of notifications.`}
      onOpenChange={onOpenChange}
      onSubmit={() => onSave({ frequency, hour, name: name.trim(), timeZone, weekday })}
      open={isOpen}
      size="sm"
      submitLabel={summary ? t`Save` : t`Add`}
      title={summary ? t`Edit summary` : t`Add a summary`}
    >
      <FormField label={t`Name`} htmlFor={`${id}-name`}>
        <Input
          autoComplete="off"
          id={`${id}-name`}
          maxLength={MAX_SUMMARY_NAME_LENGTH}
          onChange={(event) => change({ name: event.target.value })}
          required
          value={name}
        />
      </FormField>
      <FormField label={t`How often`} htmlFor={`${id}-frequency`}>
        <div className="flex gap-2">
          <Select
            value={frequency}
            onValueChange={(value) =>
              change({
                frequency: value as SummaryFrequency,
                name: renameForFrequency(settings, value as SummaryFrequency, others, t),
              })
            }
          >
            <SelectTrigger className="flex-1" id={`${id}-frequency`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="weekdays">{t`Every weekday`}</SelectItem>
              <SelectItem value="weekly">{t`Every week`}</SelectItem>
            </SelectContent>
          </Select>
          {frequency === "weekly" && (
            <Select value={String(weekday)} onValueChange={(value) => change({ weekday: Number(value) })}>
              <SelectTrigger aria-label={t`Day of the week`} className="flex-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WEEKDAYS.map((day) => (
                  <SelectItem key={day} value={String(day)}>
                    {t`On ${formatWeekday(day, language)}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </FormField>
      <FormField
        help={
          <span aria-live="polite">
            {t`Next one: ${next}, in ${languageName(language, language)}. Skipped when there is nothing to report.`}
          </span>
        }
        htmlFor={`${id}-hour`}
        label={t`Send at`}
      >
        <div className="flex gap-2">
          <Select value={String(hour)} onValueChange={(value) => change({ hour: Number(value) })}>
            <SelectTrigger className="w-28 shrink-0" id={`${id}-hour`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOURS.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {formatSummaryHour(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Combobox
            aria-label={t`Time zone`}
            className="min-w-0 flex-1"
            // Choosing the current one again clears it, which a schedule can't do without
            onValueChange={(value) => value && change({ timeZone: value })}
            options={timeZones.map((value) => ({ label: value.replaceAll("_", " "), value }))}
            value={timeZone}
          />
        </div>
      </FormField>
    </FormDialog>
  );
}
