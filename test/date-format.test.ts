import { describe, expect, test } from 'bun:test';
import { formatDate, formatDateRange, formatWeekday, toDate } from '../lib/date-format';
import { toIntlLocale } from '../lib/intl-locale';

// The exact text differs between ICU versions ("Dec" or "Dec.", narrow or
// normal spaces), so the tests check the shape of the output: which numbers
// appear, and whether there is a year, a time or seconds.
const now = new Date('2026-12-10T14:30:00Z');
const timeZone = 'UTC';
const today = new Date('2026-12-10T09:05:07Z');
const earlierThisYear = new Date('2026-03-02T17:45:30Z');
const lastYear = new Date('2025-12-10T23:30:00Z');
const languages = ['en', 'nl', 'fr', 'de'];

const hasTime = (text: string) => /\d{2}:\d{2}/.test(text);
const hasSeconds = (text: string) => /\d{2}:\d{2}:\d{2}/.test(text);

describe('formatDate', () => {
  test('date shows the day and the year, without a time', () => {
    for (const language of languages) {
      const text = formatDate(earlierThisYear, 'date', language, { timeZone });
      expect(text).toContain('2026');
      expect(text).toMatch(/\b2\b/);
      expect(hasTime(text)).toBe(false);
    }
  });

  test('dateTime adds hours and minutes on a 24-hour clock', () => {
    for (const language of languages) {
      const text = formatDate(earlierThisYear, 'dateTime', language, { timeZone });
      expect(text).toContain('2026');
      expect(text).toContain('17:45');
      expect(hasSeconds(text)).toBe(false);
      expect(text).not.toMatch(/[AP]M/i);
    }
  });

  test('dateTimeFull adds the seconds', () => {
    for (const language of languages) {
      expect(formatDate(earlierThisYear, 'dateTimeFull', language, { timeZone })).toContain(
        '17:45:30',
      );
    }
  });

  test('compact shows only the time today, no year this year, and the year before', () => {
    for (const language of languages) {
      expect(formatDate(today, 'compact', language, { timeZone, now })).toBe('09:05');
      const thisYear = formatDate(earlierThisYear, 'compact', language, { timeZone, now });
      expect(thisYear).not.toContain('2026');
      expect(hasTime(thisYear)).toBe(false);
      expect(formatDate(lastYear, 'compact', language, { timeZone, now })).toContain('2025');
    }
  });

  test('eventTime shows the seconds today, and the day with the time before', () => {
    for (const language of languages) {
      expect(formatDate(today, 'eventTime', language, { timeZone, now })).toBe('09:05:07');
      const before = formatDate(lastYear, 'eventTime', language, { timeZone, now });
      expect(before).toContain('23:30');
      expect(before).toMatch(/\b10\b/);
      expect(hasSeconds(before)).toBe(false);
      expect(before).not.toContain('2025');
    }
  });

  test('takes "today" in the given time zone', () => {
    // 23:30 UTC on 10 December is already 11 December in Brussels.
    const lateEvening = new Date('2026-12-10T23:30:00Z');
    expect(formatDate(lateEvening, 'compact', 'en', { timeZone: 'UTC', now })).toBe('23:30');
    expect(
      hasTime(formatDate(lateEvening, 'compact', 'en', { timeZone: 'Europe/Brussels', now })),
    ).toBe(false);
  });

  test('shows the day in the given time zone', () => {
    const endOfMonth = new Date('2026-11-30T23:59:59.999Z');
    expect(formatDate(endOfMonth, 'date', 'nl', { timeZone: 'UTC' })).toMatch(/\b30\b/);
    expect(formatDate(endOfMonth, 'date', 'nl', { timeZone: 'Europe/Brussels' })).toMatch(/\b1\b/);
  });

  test('accepts ISO strings and timestamps, and gives nothing for a missing or invalid value', () => {
    const iso = '2026-03-02T17:45:30Z';
    expect(formatDate(iso, 'dateTime', 'en', { timeZone })).toBe(
      formatDate(earlierThisYear, 'dateTime', 'en', { timeZone }),
    );
    expect(formatDate(earlierThisYear.getTime(), 'date', 'en', { timeZone })).toBe(
      formatDate(earlierThisYear, 'date', 'en', { timeZone }),
    );
    expect(formatDate(null, 'date', 'en')).toBe('');
    expect(formatDate(undefined, 'date', 'en')).toBe('');
    expect(formatDate('not a date', 'date', 'en')).toBe('');
  });

  test('formats English as en-US', () => {
    expect(toIntlLocale('en')).toBe('en-US');
    expect(toIntlLocale('nl')).toBe('nl');
    expect(formatDate(earlierThisYear, 'date', 'en', { timeZone })).toBe(
      new Intl.DateTimeFormat('en-US', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone,
      }).format(earlierThisYear),
    );
  });
});

describe('upcoming moments', () => {
  test('name the day of the week and the time, without the year', () => {
    for (const language of languages) {
      const text = formatDate('2027-01-04T07:00:00Z', 'upcoming', language, { timeZone: 'Europe/Brussels' });
      expect(text).toContain(formatWeekday(1, language));
      expect(text).toContain('08:00');
      expect(text).not.toContain('2027');
    }
  });

  test('weekdays count from Monday', () => {
    expect([1, 5, 7].map((weekday) => formatWeekday(weekday, 'en'))).toEqual(['Monday', 'Friday', 'Sunday']);
    expect(formatWeekday(1, 'nl')).toBe('maandag');
  });
});

describe('formatDateRange', () => {
  test('names both ends once each, with the year', () => {
    for (const language of languages) {
      const text = formatDateRange('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z', language, {
        timeZone,
      });
      expect(text).toMatch(/\b1\b/);
      expect(text).toMatch(/\b31\b/);
      expect(text).toContain('2026');
    }
  });

  test('shows both years when the period crosses one', () => {
    const text = formatDateRange('2026-11-15T00:00:00Z', '2027-01-14T00:00:00Z', 'en', {
      timeZone,
    });
    expect(text).toContain('2026');
    expect(text).toContain('2027');
  });

  test('falls back to the one known end', () => {
    expect(formatDateRange(null, '2026-12-31T00:00:00Z', 'en', { timeZone })).toBe(
      formatDate('2026-12-31T00:00:00Z', 'date', 'en', { timeZone }),
    );
    expect(formatDateRange(null, null, 'en')).toBe('');
  });

  test('does not fail when the ends are swapped', () => {
    const text = formatDateRange('2026-12-31T00:00:00Z', '2026-12-01T00:00:00Z', 'en', {
      timeZone,
    });
    expect(text).toContain('31');
  });
});

describe('toDate', () => {
  test('keeps valid dates and drops the rest', () => {
    expect(toDate(earlierThisYear)).toBe(earlierThisYear);
    expect(toDate('2026-03-02T17:45:30Z')?.getTime()).toBe(earlierThisYear.getTime());
    expect(toDate('')).toBeNull();
    expect(toDate(new Date('nope'))).toBeNull();
  });
});
