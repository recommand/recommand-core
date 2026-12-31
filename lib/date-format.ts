import { toIntlLocale } from '@core/lib/intl-locale';

/**
 * Dates and times as the app shows them, in the user's language. Each format
 * has one fixed shape, so a date looks the same on every page. In English:
 *
 * - `date`: Dec 10, 2026, for days such as a creation or expiry date;
 * - `dateTime`: Dec 10, 2026, 11:45, for moments;
 * - `dateTimeFull`: Dec 10, 2026, 11:45:07, for the tooltip of a shorter format;
 * - `compact`: 11:45 today, Dec 10 this year, Dec 10, 2025 before, for lists;
 * - `eventTime`: 11:45:07 today, Dec 10, 11:45 before, for timelines;
 * - `upcoming`: Thursday, Dec 10 at 11:45, for something planned in the coming days.
 *
 * Times use the 24-hour clock in every language. Without a `timeZone`, the
 * browser's time zone applies.
 */

export type DateFormat = 'date' | 'dateTime' | 'dateTimeFull' | 'compact' | 'eventTime' | 'upcoming';

export type DateInput = Date | string | number;

export interface DateFormatOptions {
  /** An IANA time zone, such as `UTC` or `Europe/Brussels`. */
  timeZone?: string;
  /** The moment `compact` and `eventTime` compare with, the current time by default. */
  now?: Date;
}

const DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
const DAY_MONTH: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
const DATE_TIME: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
};
const DATE_TIME_FULL: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'medium',
  hourCycle: 'h23',
};
const TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const TIME_SECONDS: Intl.DateTimeFormatOptions = { ...TIME, second: '2-digit' };
const DAY_MONTH_TIME: Intl.DateTimeFormatOptions = { ...DAY_MONTH, ...TIME };
const UPCOMING: Intl.DateTimeFormatOptions = { ...DAY_MONTH_TIME, weekday: 'long' };
const CALENDAR_DAY: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(locale: string, options: Intl.DateTimeFormatOptions, timeZone?: string) {
  const key = `${locale}|${timeZone ?? ''}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, timeZone ? { ...options, timeZone } : options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** The value as a `Date`, or null when it is missing or not a valid date. */
export function toDate(value: DateInput | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The calendar day of a moment in a time zone, such as `2026-12-10`. */
function calendarDay(date: Date, timeZone?: string) {
  const parts = getFormatter('en-US', CALENDAR_DAY, timeZone).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function optionsFor(date: Date, format: DateFormat, timeZone: string | undefined, now: Date) {
  switch (format) {
    case 'date':
      return DATE;
    case 'dateTime':
      return DATE_TIME;
    case 'dateTimeFull':
      return DATE_TIME_FULL;
    case 'compact': {
      const day = calendarDay(date, timeZone);
      const today = calendarDay(now, timeZone);
      if (day === today) return TIME;
      return day.slice(0, 4) === today.slice(0, 4) ? DAY_MONTH : DATE;
    }
    case 'eventTime':
      return calendarDay(date, timeZone) === calendarDay(now, timeZone)
        ? TIME_SECONDS
        : DAY_MONTH_TIME;
    case 'upcoming':
      return UPCOMING;
  }
}

/**
 * Formats a date in one of the app's formats. A missing or invalid value
 * gives an empty string.
 */
export function formatDate(
  value: DateInput | null | undefined,
  format: DateFormat,
  language: string,
  { timeZone, now = new Date() }: DateFormatOptions = {},
): string {
  const date = toDate(value);
  if (!date) return '';
  return getFormatter(
    toIntlLocale(language),
    optionsFor(date, format, timeZone, now),
    timeZone,
  ).format(date);
}

/**
 * Formats a period between two days in the `date` format, without repeating
 * what both ends share: Dec 1 – 31, 2026.
 */
export function formatDateRange(
  start: DateInput | null | undefined,
  end: DateInput | null | undefined,
  language: string,
  { timeZone }: Pick<DateFormatOptions, 'timeZone'> = {},
): string {
  const from = toDate(start);
  const to = toDate(end);
  if (!from || !to) return formatDate(from ?? to, 'date', language, { timeZone });
  const formatter = getFormatter(toIntlLocale(language), DATE, timeZone);
  if (from.getTime() > to.getTime()) {
    return `${formatter.format(from)} – ${formatter.format(to)}`;
  }
  return formatter.formatRange(from, to);
}

/** The name of a day of the week, where 1 is Monday and 7 is Sunday: Monday. */
export function formatWeekday(weekday: number, language: string): string {
  // January 1, 2024 was a Monday
  const day = Date.UTC(2024, 0, weekday);
  return getFormatter(toIntlLocale(language), { weekday: 'long' }, 'UTC').format(day);
}
