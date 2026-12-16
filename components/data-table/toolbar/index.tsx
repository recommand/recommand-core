import { Button } from '@core/components/ui/button';
import { Input } from '@core/components/ui/input';
import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import type { Table } from '@tanstack/react-table';
import { X } from 'lucide-react';
import React from 'react';
import { DataTableDateRangeFilter } from './date-range-filter';
import { DataTableFacetedFilter } from './faceted-filter';
import { useThrottledInput } from './use-throttled-input';
import { DataTableViewOptions } from './view-options';

// Define the structure for filter configurations
export interface FilterConfig<TData> {
  id: keyof TData | string;
  title: string;
  options?: {
    label: string;
    value: string;
    icon?: React.ComponentType<{ className?: string }>;
  }[];
  /** The options exclude each other: choosing one replaces the one chosen before. */
  single?: boolean;
  /**
   * A date filter: besides the `options`, a range of days can be picked on a
   * calendar, kept as `2026-12-01..2026-12-10` (see `@core/lib/custom-date-range`).
   */
  customDateRange?: boolean;
  component?: React.ReactNode; // To render custom filter components
}

interface DataTableToolbarProps<TData> {
  table: Table<TData>;
  searchColumn?: keyof TData | string;
  enableGlobalSearch?: boolean; // global search makes the search field work for all columns
  throttleGlobalSearch?: boolean;
  searchPlaceholder?: string;
  filterColumns?: FilterConfig<TData>[];
  /**
   * Whether the page's own filters, such as a view in `filterColumns`, narrow
   * the list, so Reset shows; `onReset` then clears them along with the
   * table's.
   */
  isFiltered?: boolean;
  /**
   * Whether the filters wrap onto more lines when they do not fit. Without
   * wrapping they stay on one line and scroll sideways, so the table below
   * keeps its place when the space around it changes, such as when a side
   * panel opens.
   */
  wrap?: boolean;
  onReset?: () => void;
}

export function DataTableToolbar<TData>({
  table,
  searchColumn,
  enableGlobalSearch,
  throttleGlobalSearch = false,
  searchPlaceholder,
  filterColumns,
  isFiltered: isFilteredByPage = false,
  wrap = true,
  onReset,
}: DataTableToolbarProps<TData>) {
  const { t } = useTranslation();
  const resolvedSearchPlaceholder = searchPlaceholder ?? t`Search...`;
  const globalFilter = (table.getState().globalFilter as string) ?? '';
  const throttledGlobalSearch = useThrottledInput({
    enabled: Boolean(enableGlobalSearch && throttleGlobalSearch),
    value: globalFilter,
    onChange: (value) => table.setGlobalFilter(value),
  });

  const isFiltered =
    isFilteredByPage ||
    table.getState().columnFilters.length > 0 ||
    Boolean(table.getState().globalFilter);

  return (
    <div className="flex items-start justify-between gap-2">
      <div
        className={cn(
          'flex flex-1 items-center gap-2',
          wrap ? 'flex-wrap' : 'min-w-0 -m-1 overflow-x-auto p-1 [scrollbar-width:none]',
        )}
      >
        {searchColumn && !enableGlobalSearch && (
          <Input
            data-table-search=""
            placeholder={resolvedSearchPlaceholder}
            value={(table.getColumn(searchColumn as string)?.getFilterValue() as string) ?? ''}
            onChange={(event) =>
              table.getColumn(searchColumn as string)?.setFilterValue(event.target.value)
            }
            className="w-full sm:w-[250px]"
          />
        )}
        {enableGlobalSearch && (
          <Input
            data-table-search=""
            placeholder={resolvedSearchPlaceholder}
            value={throttleGlobalSearch ? throttledGlobalSearch.inputValue : globalFilter}
            onChange={(event) => {
              const value = event.target.value;

              if (throttleGlobalSearch) {
                throttledGlobalSearch.setValue(value);
                return;
              }

              table.setGlobalFilter(value);
            }}
            className="w-full sm:w-[250px]"
          />
        )}
        {filterColumns?.map((filterConfig) => {
          if (filterConfig.component) {
            return (
              <React.Fragment key={filterConfig.id as string}>
                {filterConfig.component}
              </React.Fragment>
            );
          }
          if (filterConfig.customDateRange) {
            return (
              <DataTableDateRangeFilter
                key={filterConfig.id as string}
                column={table.getColumn(filterConfig.id as string)}
                title={filterConfig.title}
                options={filterConfig.options ?? []}
              />
            );
          }
          if (filterConfig.options) {
            return (
              <DataTableFacetedFilter
                key={filterConfig.id as string}
                column={table.getColumn(filterConfig.id as string)}
                title={filterConfig.title}
                options={filterConfig.options}
                single={filterConfig.single}
              />
            );
          }
          return null;
        })}
        {isFiltered && (
          <Button
            variant="ghost"
            onClick={() => {
              table.resetColumnFilters();
              if (enableGlobalSearch) {
                if (throttleGlobalSearch) throttledGlobalSearch.clear();
                else table.setGlobalFilter('');
              } else if (searchColumn) {
                table.getColumn(searchColumn as string)?.setFilterValue('');
              }
              onReset?.();
            }}
            className="px-2 lg:px-3"
          >
            {t`Reset`}
            <X />
          </Button>
        )}
      </div>
      <DataTableViewOptions table={table} />
    </div>
  );
}
