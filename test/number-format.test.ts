import { describe, expect, test } from 'bun:test';
import { formatAmount, formatNumber } from '../lib/number-format';

describe('formatNumber', () => {
  test('groups digits the way the language does', () => {
    expect(formatNumber(1234567, 'en')).toBe('1,234,567');
    expect(formatNumber(1234567, 'nl')).toBe('1.234.567');
  });

  test('accepts numeric strings and gives nothing for a missing or invalid value', () => {
    expect(formatNumber('12.5', 'en')).toBe('12.5');
    expect(formatNumber(null, 'en')).toBe('');
    expect(formatNumber('', 'en')).toBe('');
    expect(formatNumber('abc', 'en')).toBe('');
  });
});

describe('formatAmount', () => {
  test('shows the currency and two decimals', () => {
    for (const language of ['en', 'nl', 'fr', 'de']) {
      const text = formatAmount(1234.5, 'EUR', language);
      expect(text).toContain('€');
      expect(text).toMatch(/50/);
      expect(text).toMatch(/1.?234/);
    }
  });

  test('puts an unknown currency code after the amount', () => {
    expect(formatAmount(10, 'XX', 'en')).toBe('10.00 XX');
  });

  test('gives nothing without an amount', () => {
    expect(formatAmount(null, 'EUR', 'en')).toBe('');
  });
});
