import { toIntlLocale } from '@core/lib/intl-locale';

const formatters = new Map<string, Intl.NumberFormat>();

function getFormatter(language: string, options: Intl.NumberFormatOptions) {
  const locale = toIntlLocale(language);
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Formats a number in the user's language, such as a count (1,234) or a
 * quantity. A missing or invalid value gives an empty string.
 */
export function formatNumber(
  value: number | string | null | undefined,
  language: string,
  options: Intl.NumberFormatOptions = {},
): string {
  const number = toNumber(value);
  return number === null ? '' : getFormatter(language, options).format(number);
}

/**
 * Formats an amount of money in the user's language, with the currency's
 * symbol and its usual number of decimals: €1,234.50 in English, 1.234,50 €
 * in German. An unknown currency code is shown after the amount instead. A
 * missing or invalid amount gives an empty string.
 */
export function formatAmount(
  amount: number | string | null | undefined,
  currency: string,
  language: string,
): string {
  const number = toNumber(amount);
  if (number === null) return '';
  try {
    return getFormatter(language, { style: 'currency', currency }).format(number);
  } catch {
    return `${getFormatter(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(number)} ${currency}`;
  }
}
