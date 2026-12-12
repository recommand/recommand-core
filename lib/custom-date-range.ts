/**
 * A range of whole days, as a date filter keeps it in the URL:
 * `2026-12-01..2026-12-10`, both days included, in the viewer's time zone.
 */
export type CustomDateRange = { from: Date; to: Date };

const CUSTOM_DATE_RANGE = /^(\d{4})-(\d{2})-(\d{2})\.\.(\d{4})-(\d{2})-(\d{2})$/;

function toDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfDay(year: number, month: number, day: number): Date | undefined {
  const date = new Date(year, month - 1, day);
  // Rejects days that do not exist, such as February 30, which `Date` moves on
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  return date;
}

export function formatCustomDateRange({ from, to }: CustomDateRange): string {
  return `${toDay(from)}..${toDay(to)}`;
}

/**
 * The first and last day of a range in a filter value, each at the start of
 * the day, or `undefined` for any other value. Ends given the wrong way
 * round are swapped.
 */
export function parseCustomDateRange(value: string | undefined): CustomDateRange | undefined {
  const match = value?.match(CUSTOM_DATE_RANGE);
  if (!match) return undefined;
  const [first, second] = [
    startOfDay(Number(match[1]), Number(match[2]), Number(match[3])),
    startOfDay(Number(match[4]), Number(match[5]), Number(match[6])),
  ];
  if (!first || !second) return undefined;
  return first <= second ? { from: first, to: second } : { from: second, to: first };
}
