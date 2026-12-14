import { describe, expect, test } from 'bun:test';
import { formatCustomDateRange, parseCustomDateRange } from '../lib/custom-date-range';

describe('custom date range', () => {
  test('reads both days at the start of the local day', () => {
    expect(parseCustomDateRange('2026-11-25..2026-12-10')).toEqual({
      from: new Date(2026, 10, 25),
      to: new Date(2026, 11, 10),
    });
  });

  test('takes a single day', () => {
    expect(parseCustomDateRange('2026-12-10..2026-12-10')).toEqual({
      from: new Date(2026, 11, 10),
      to: new Date(2026, 11, 10),
    });
  });

  test('swaps ends given the wrong way round', () => {
    expect(parseCustomDateRange('2026-12-10..2026-12-01')).toEqual({
      from: new Date(2026, 11, 1),
      to: new Date(2026, 11, 10),
    });
  });

  test('ignores presets, days that do not exist and other text', () => {
    for (const value of [undefined, '', '7d', '2026-02-30..2026-03-02', '2026-12-01', '2026-12-01..2026-12-10x']) {
      expect(parseCustomDateRange(value)).toBeUndefined();
    }
  });

  test('writes the days back as it reads them', () => {
    const range = { from: new Date(2026, 0, 5, 15, 30), to: new Date(2026, 1, 3) };
    expect(formatCustomDateRange(range)).toBe('2026-01-05..2026-02-03');
    expect(formatCustomDateRange(parseCustomDateRange('2026-01-05..2026-02-03')!)).toBe('2026-01-05..2026-02-03');
  });
});
