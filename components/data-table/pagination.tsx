import { Button } from '@core/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@core/components/ui/select';
import { useTranslation } from '@core/hooks/use-translation';
import { formatNumber } from '@core/lib/number-format';
import type { Table } from '@tanstack/react-table';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from 'lucide-react';

const PAGE_SIZES = [10, 25, 50, 100];

interface DataTablePaginationProps<TData> {
  table: Table<TData>;
  /**
   * `full` (the default) shows the selection count, the page size and buttons
   * to every end. `compact` leads with the range, such as "1–10 of 24", then
   * the page size, the page and buttons to every end, in the table head's type.
   */
  variant?: 'full' | 'compact';
  /** For `compact`: a short note after the range, such as "Read-only". */
  note?: string;
}

export function DataTablePagination<TData>({
  table,
  variant = 'full',
  note,
}: DataTablePaginationProps<TData>) {
  const { t, language } = useTranslation();

  if (variant === 'compact') {
    const { pageIndex, pageSize } = table.getState().pagination;
    // The table's row count: the server's total with manual pagination,
    // otherwise the rows left after filtering.
    const total = table.getRowCount();
    const first = total === 0 ? 0 : pageIndex * pageSize + 1;
    const last = Math.min(total, (pageIndex + 1) * pageSize);
    const pageCount = Math.max(1, table.getPageCount());
    const format = (value: number) => formatNumber(value, language);
    const pageSizes = PAGE_SIZES.includes(pageSize) ? PAGE_SIZES : [...PAGE_SIZES, pageSize].sort((a, b) => a - b);
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pt-1">
        <p className="text-table-head text-muted-foreground tabular-nums [text-transform:var(--table-head-transform)]">
          {t`${format(first)}–${format(last)} of ${format(total)}`}
          {note && ` · ${note}`}
        </p>
        <div className="flex items-center gap-x-5">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>{t`Rows`}</span>
            <Select value={`${pageSize}`} onValueChange={(value) => table.setPageSize(Number(value))}>
              <SelectTrigger size="sm" className="w-[4.5rem]" aria-label={t`Rows per page`}>
                <SelectValue placeholder={pageSize} />
              </SelectTrigger>
              <SelectContent side="top">
                {pageSizes.map((size) => (
                  <SelectItem key={size} value={`${size}`}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
            {t`Page ${format(pageIndex + 1)} of ${format(pageCount)}`}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              className="max-sm:hidden"
              onClick={() => table.setPageIndex(0)}
              disabled={!table.getCanPreviousPage()}
            >
              <span className="sr-only">{t`Go to first page`}</span>
              <ChevronsLeftIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
            >
              <span className="sr-only">{t`Go to previous page`}</span>
              <ChevronLeftIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
            >
              <span className="sr-only">{t`Go to next page`}</span>
              <ChevronRightIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              className="max-sm:hidden"
              onClick={() => table.setPageIndex(table.getPageCount() - 1)}
              disabled={!table.getCanNextPage()}
            >
              <span className="sr-only">{t`Go to last page`}</span>
              <ChevronsRightIcon />
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-2">
      <div className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
        {t`${table.getFilteredSelectedRowModel().rows.length} of ${table.getFilteredRowModel().rows.length} rows selected.`}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 lg:gap-x-8">
        <div className="flex items-center space-x-2">
          <p className="text-sm text-muted-foreground">{t`Rows per page`}</p>
          <Select
            value={`${table.getState().pagination.pageSize}`}
            onValueChange={(value) => {
              table.setPageSize(Number(value));
            }}
          >
            <SelectTrigger size="sm" className="w-[70px]">
              <SelectValue placeholder={table.getState().pagination.pageSize} />
            </SelectTrigger>
            <SelectContent side="top">
              {[10, 20, 30, 40, 50, 100, 200].map((pageSize) => (
                <SelectItem key={pageSize} value={`${pageSize}`}>
                  {pageSize}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-[100px] items-center justify-center text-sm whitespace-nowrap">
          {t`Page ${table.getState().pagination.pageIndex + 1} of ${table.getPageCount()}`}
        </div>
        <div className="flex items-center space-x-2">
          <Button
            variant="outline"
            size="icon-sm"
            className="hidden lg:flex"
            onClick={() => table.setPageIndex(0)}
            disabled={!table.getCanPreviousPage()}
          >
            <span className="sr-only">{t`Go to first page`}</span>
            <ChevronsLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            <span className="sr-only">{t`Go to previous page`}</span>
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            <span className="sr-only">{t`Go to next page`}</span>
            <ChevronRightIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            className="hidden lg:flex"
            onClick={() => table.setPageIndex(table.getPageCount() - 1)}
            disabled={!table.getCanNextPage()}
          >
            <span className="sr-only">{t`Go to last page`}</span>
            <ChevronsRightIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}
