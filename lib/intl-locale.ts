/**
 * The locale `Intl` formats dates and numbers with for each app language. A
 * language not listed is passed as is.
 */
const LOCALE_BY_LANGUAGE: Record<string, string> = {
  en: 'en-US',
};

export function toIntlLocale(language: string): string {
  return LOCALE_BY_LANGUAGE[language] ?? language;
}
