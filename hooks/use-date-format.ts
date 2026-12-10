import { useTranslation } from '@core/hooks/use-translation';
import {
  type DateFormat,
  type DateFormatOptions,
  type DateInput,
  formatDate,
  formatDateRange,
} from '@core/lib/date-format';
import { useCallback, useMemo } from 'react';

/**
 * The app's date formats (see `@core/lib/date-format`) in the user's language.
 * `format(value, 'compact')` and the others give an empty string for a
 * missing or invalid value.
 */
export const useDateFormat = () => {
  const { language } = useTranslation();

  const format = useCallback(
    (value: DateInput | null | undefined, dateFormat: DateFormat, options?: DateFormatOptions) =>
      formatDate(value, dateFormat, language, options),
    [language],
  );

  return useMemo(
    () => ({
      language,
      format,
      formatDateTime: (value: DateInput | null | undefined, options?: DateFormatOptions) =>
        format(value, 'dateTime', options),
      formatDateRange: (
        start: DateInput | null | undefined,
        end: DateInput | null | undefined,
        options?: Pick<DateFormatOptions, 'timeZone'>,
      ) => formatDateRange(start, end, language, options),
    }),
    [language, format],
  );
};
