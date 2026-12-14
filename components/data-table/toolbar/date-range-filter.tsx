import { Badge } from '@core/components/ui/badge';
import { Button } from '@core/components/ui/button';
import { Calendar } from '@core/components/ui/calendar';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@core/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@core/components/ui/popover';
import { Separator } from '@core/components/ui/separator';
import { useDateFormat } from '@core/hooks/use-date-format';
import { useMediaQuery } from '@core/hooks/use-media-query';
import { useTranslation } from '@core/hooks/use-translation';
import { formatCustomDateRange, parseCustomDateRange } from '@core/lib/custom-date-range';
import { cn } from '@core/lib/utils';
import type { Column } from '@tanstack/react-table';
import { CalendarRange, CheckIcon, ChevronDownIcon, ChevronLeftIcon } from 'lucide-react';
import { useState } from 'react';
import type { DateRange } from 'react-day-picker';

interface DataTableDateRangeFilterProps<TData, TValue> {
  column?: Column<TData, TValue>;
  title?: string;
  /** The ranges offered in one click, such as the last 7 days. */
  options: { label: string; value: string }[];
}

/**
 * The first click on a day starts a range and the second ends it, whichever
 * of the two days comes first. A click after that starts a new range.
 */
function addDay(range: DateRange | undefined, day: Date): DateRange {
  if (!range?.from || range.to) return { from: day, to: undefined };
  return day < range.from ? { from: day, to: range.from } : { from: range.from, to: day };
}

function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/**
 * A date filter that takes one of the `options` or a range of days picked on
 * a calendar, which it keeps as `2026-12-01..2026-12-10` (see
 * `@core/lib/custom-date-range`). Choosing the chosen option again clears it.
 */
export function DataTableDateRangeFilter<TData, TValue>({
  column,
  title,
  options,
}: DataTableDateRangeFilterProps<TData, TValue>) {
  const { t } = useTranslation();
  const { formatDateRange } = useDateFormat();
  const isWide = useMediaQuery('(min-width: 768px)');
  const value = (column?.getFilterValue() as string[] | undefined)?.[0];
  const customRange = parseCustomDateRange(value);
  const selectedLabel = customRange
    ? formatDateRange(customRange.from, customRange.to)
    : options.find((option) => option.value === value)?.label;
  const [open, setOpen] = useState(false);
  const [isPickingRange, setIsPickingRange] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>();
  const [month, setMonth] = useState<Date>(() => new Date());
  const today = new Date();

  const startPickingRange = () => {
    setDraft(customRange);
    // The month the range ends in, or this month, comes last
    setMonth(addMonths(customRange?.to ?? today, isWide ? -1 : 0));
    setIsPickingRange(true);
  };

  const choose = (next: string | undefined) => {
    column?.setFilterValue(next ? [next] : undefined);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setIsPickingRange(false);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            data-filtered={selectedLabel ? '' : undefined}
            className="font-normal data-filtered:border-primary data-filtered:bg-active"
          />
        }
      >
        {title}
        {selectedLabel && (
          <>
            <Separator orientation="vertical" className="mx-1 h-4" />
            <Badge variant="secondary" className="px-1 lg:hidden">
              1
            </Badge>
            <Badge variant="secondary" className="hidden px-1 lg:inline-flex">
              {selectedLabel}
            </Badge>
          </>
        )}
        <ChevronDownIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent className={cn('p-0', isPickingRange ? 'w-auto' : 'w-max min-w-[200px]')} align="start">
        {isPickingRange ? (
          <div>
            <Calendar
              mode="range"
              selected={draft}
              onSelect={(_range, day) => setDraft(addDay(draft, day))}
              month={month}
              onMonthChange={setMonth}
              numberOfMonths={isWide ? 2 : 1}
              endMonth={today}
              disabled={{ after: today }}
              autoFocus
            />
            <div className="flex items-center justify-between gap-2 border-t p-2">
              <Button variant="ghost" size="sm" onClick={() => setIsPickingRange(false)}>
                <ChevronLeftIcon />
                {t`Back`}
              </Button>
              <span className="truncate text-muted-foreground">
                {draft?.from ? formatDateRange(draft.from, draft.to ?? draft.from) : t`Pick the first day`}
              </span>
              <Button
                size="sm"
                disabled={!draft?.from}
                onClick={() => {
                  if (!draft?.from) return;
                  choose(formatCustomDateRange({ from: draft.from, to: draft.to ?? draft.from }));
                }}
              >
                {t`Apply`}
              </Button>
            </div>
          </div>
        ) : (
          <Command>
            <CommandInput placeholder={title} />
            <CommandList>
              <CommandEmpty>{t`No results found.`}</CommandEmpty>
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.value}
                    onSelect={() => choose(option.value === value ? undefined : option.value)}
                  >
                    <span>{option.label}</span>
                    <CheckIcon
                      className={cn('ml-auto h-4 w-4 shrink-0', option.value !== value && 'invisible')}
                    />
                  </CommandItem>
                ))}
                <CommandItem onSelect={startPickingRange}>
                  <CalendarRange className="h-4 w-4" />
                  <span className="whitespace-nowrap">{t`Custom range…`}</span>
                  <CheckIcon className={cn('ml-auto h-4 w-4 shrink-0', !customRange && 'invisible')} />
                </CommandItem>
              </CommandGroup>
              {customRange && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem onSelect={() => choose(undefined)} className="justify-center text-center">
                      {t`Clear filters`}
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
