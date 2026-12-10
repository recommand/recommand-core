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

interface DataTablePaginationProps<TData> {
  table: Table<TData>;
  /**
   * `full` (the default) shows the selection count, the page size and buttons
   * to every end. `compact` shows only the range, such as "1–10 of 24", with
   * Previous and Next, for lists that don't select rows.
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
    const format = (value: number) => formatNumber(value, language);
    return (
      <div className="flex items-center justify-between gap-4 pt-1">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t`${format(first)}–${format(last)} of ${format(total)}`}
          {note && ` · ${note}`}
        </p>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            {t`Previous`}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            {t`Next`}
          </Button>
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
