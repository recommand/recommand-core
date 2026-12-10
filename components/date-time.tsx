import { useDateFormat } from '@core/hooks/use-date-format';
import { type DateFormat, type DateInput, toDate } from '@core/lib/date-format';
import type { ReactNode } from 'react';

/**
 * A date or time in one of the app's formats, as a `<time>` element. The
 * formats that leave out the year or the day (`compact` and `eventTime`) show
 * the full date and time on hover.
 */
export function DateTime({
  value,
  format = 'dateTime',
  timeZone,
  now,
  fallback = null,
  className,
}: {
  value: DateInput | null | undefined;
  format?: DateFormat;
  timeZone?: string;
  now?: Date;
  /** Shown when there is no valid value. */
  fallback?: ReactNode;
  className?: string;
}) {
  const { format: formatDate } = useDateFormat();
  const date = toDate(value);
  if (!date) return <>{fallback}</>;
  const isShortened = format === 'compact' || format === 'eventTime';
  return (
    <time
      dateTime={date.toISOString()}
      title={isShortened ? formatDate(date, 'dateTimeFull', { timeZone }) : undefined}
      className={className}
    >
      {formatDate(date, format, { timeZone, now })}
    </time>
  );
}
