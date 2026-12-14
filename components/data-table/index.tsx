import { Button } from '@core/components/ui/button';
import { Input } from '@core/components/ui/input';
import { Skeleton } from '@core/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@core/components/ui/table';
import { useTranslation } from '@core/hooks/use-translation';
import { formatNumber } from '@core/lib/number-format';
import { cn } from '@core/lib/utils';
import { type ColumnDef, flexRender, type Row, type Table as TanstackTable } from '@tanstack/react-table';
import { Loader2 } from 'lucide-react';
import React, { useCallback, useRef, useState } from 'react';
import { type RowShortcut, TableKeyboardHelp, useTableKeyboard } from './keyboard';
import {
  type DataTableInfiniteScrollOptions,
  type DataTableVirtualizationOptions,
  useDataTableVirtualizer,
  useInfiniteScrollTrigger,
  useLockedTableColumns,
} from './virtual';

export type { RowShortcut } from './keyboard';
export type {
  DataTableInfiniteScrollOptions,
  DataTableVirtualizationOptions,
  DataTableVirtualSnapshot,
} from './virtual';

interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  table: TanstackTable<TData>;
  topSummaryRow?: React.ReactNode;
  summaryRow?: React.ReactNode;
  renderSubComponent?: (props: { row: any }) => React.ReactNode;
  enableGlobalFilter?: boolean;
  globalFilterPlaceholder?: string;
  /**
   * Focus the search field on mount. Turn this off on screens that bind the
   * arrow keys themselves (a focused text input swallows them).
   */
  autoFocusGlobalFilter?: boolean;
  rowClassName?: (row: any) => string | undefined;
  /**
   * Props for each row. A row with an `onClick` can also be reached with Tab
   * and opened with Enter or Space.
   */
  rowProps?: (row: any) => React.HTMLAttributes<HTMLTableRowElement>;
  /**
   * How the list sits on the page:
   * - `contained` (the default): in a bordered box with rounded corners;
   * - `gutter`: inside the page gutter without a box, for working through
   *   items one by one with the detail beside the list; a selected row is
   *   rounded;
   * - `edge`: running to the edges of the work area, for scanning many items
   *   with many columns, with the detail in a drawer; a selected row is
   *   square. Place it directly in the page's content, whose gutter it
   *   cancels.
   */
  arrangement?: 'contained' | 'gutter' | 'edge';
  /**
   * Moves through the rows with the keyboard, for the main list of a page:
   * ↑/↓ or k/j, Enter, o, x, / and ?, plus the page's own `shortcuts` for the
   * current row. Only one list on a page should take the keys.
   */
  keyboardNavigation?: boolean | { shortcuts?: RowShortcut<TData>[] };
  /** Shows placeholder rows while the list loads, in place of "No results". */
  isLoading?: boolean;
  /**
   * Virtualizes table rows with `@tanstack/react-virtual` so large lists stay
   * snappy. Automatically enabled when `infiniteScroll` is provided unless
   * explicitly set to `false`.
   */
  virtualize?: boolean | DataTableVirtualizationOptions;
  /**
   * Loads more rows automatically as the user scrolls toward the bottom of the
   * list, and shows a compact loaded-count footer with loading and retry state.
   */
  infiniteScroll?: DataTableInfiniteScrollOptions;
  /**
   * When this key changes (for example on filter, tab or sort changes), resets
   * scroll position back to the top of the table if the user had scrolled past it.
   */
  scrollResetKey?: string | number;
}

const LOADING_ROWS = 5;

const arrangementClasses = {
  contained: 'overflow-hidden rounded-xl border',
  gutter:
    '[&_tr[data-state=selected]]:bg-transparent [&_tr[data-state=selected]>td]:bg-active [&_tr[data-state=selected]>td:first-child]:rounded-l-lg [&_tr[data-state=selected]>td:last-child]:rounded-r-lg',
  edge: '-mx-gutter [&_tr>*:first-child]:pl-gutter [&_tr>*:last-child]:pr-gutter',
};

export function DataTable<TData, TValue>({
  columns,
  table,
  topSummaryRow,
  summaryRow,
  renderSubComponent,
  enableGlobalFilter = false,
  globalFilterPlaceholder = 'Zoeken...',
  autoFocusGlobalFilter = true,
  rowClassName,
  rowProps,
  arrangement = 'contained',
  keyboardNavigation = false,
  isLoading = false,
  virtualize,
  infiniteScroll,
  scrollResetKey,
}: DataTableProps<TData, TValue>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [isKeyboardHelpOpen, setIsKeyboardHelpOpen] = useState(false);
  // o opens a row's page through its first link, so the overview only
  // offers it when the rows have one.
  const [hasFullPage, setHasFullPage] = useState(false);
  const shortcuts = (typeof keyboardNavigation === 'object' && keyboardNavigation.shortcuts) || [];

  const rows = table.getRowModel().rows;
  const isVirtualized = virtualize === undefined ? Boolean(infiniteScroll) : Boolean(virtualize);
  const virtualOptions = typeof virtualize === 'object' ? virtualize : undefined;
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? index, [rows]);

  const {
    scrollElement,
    virtualItems,
    paddingTop,
    paddingBottom,
    measureElement,
    scrollToIndex,
  } = useDataTableVirtualizer({
    enabled: isVirtualized,
    count: isLoading ? 0 : rows.length,
    getItemKey,
    containerRef,
    bodyRef,
    options: virtualOptions,
    scrollResetKey,
  });

  const lastRenderedIndex =
    virtualItems.length > 0 ? virtualItems[virtualItems.length - 1].index : null;

  useInfiniteScrollTrigger({
    infiniteScroll,
    isLoading,
    isVirtualized,
    totalLoadedRows: rows.length,
    lastRenderedIndex,
    scrollElement,
    sentinelRef,
  });

  useTableKeyboard({
    enabled: Boolean(keyboardNavigation),
    bodyRef,
    table,
    shortcuts,
    scrollToIndex: isVirtualized ? scrollToIndex : undefined,
    onShowHelp: () => {
      setHasFullPage(bodyRef.current?.querySelector(':scope > tr[data-row-id] a[href]') != null);
      setIsKeyboardHelpOpen(true);
    },
  });
  const [globalFilter, setGlobalFilter] = useState('');
  const isGlobalFilterEnabled = enableGlobalFilter && table.getState().globalFilter !== undefined;
  const { t, language } = useTranslation();
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const visibleColumnCount = visibleLeafColumns.length || columns.length;
  const visibleColumnSignature = visibleLeafColumns.map((column) => column.id).join('\n');
  const lockedColumnLayout = useLockedTableColumns({
    enabled: isVirtualized,
    tableRef,
    columnSignature: visibleColumnSignature,
    columnCount: visibleLeafColumns.length,
    hasRows: !isLoading && rows.length > 0,
  });
  const isLayoutLocked = lockedColumnLayout !== null;

  const getColumnStyle = (column: any) => {
    if (isLayoutLocked) return undefined;

    const widthPercent = column.columnDef.meta?.widthPercent;

    if (typeof widthPercent === 'number') {
      return { width: `${widthPercent}%` };
    }

    return column.columnDef.size && column.columnDef.size !== table._getDefaultColumnDef().size
      ? { width: `${column.columnDef.size}px` }
      : undefined;
  };
  const getCellClassName = (cell: any) => {
    const cellClassName = cell.column.columnDef.meta?.cellClassName;

    return typeof cellClassName === 'function' ? cellClassName(cell) : cellClassName;
  };
  const getCellStyle = (cell: any) => {
    const cellStyle = cell.column.columnDef.meta?.cellStyle;
    const resolvedCellStyle = typeof cellStyle === 'function' ? cellStyle(cell) : cellStyle;

    return {
      ...getColumnStyle(cell.column),
      ...resolvedCellStyle,
    };
  };

  const renderRow = (row: Row<TData>, virtualIndex?: number) => {
    const resolvedRowProps = rowProps?.(row);
    const isClickable = Boolean(resolvedRowProps?.onClick);

    return (
      <React.Fragment key={row.id}>
        <TableRow
          {...resolvedRowProps}
          ref={virtualIndex !== undefined ? measureElement : undefined}
          data-index={virtualIndex}
          data-row-id={keyboardNavigation ? row.id : undefined}
          tabIndex={resolvedRowProps?.tabIndex ?? (isClickable ? 0 : undefined)}
          onKeyDown={(event) => {
            resolvedRowProps?.onKeyDown?.(event);
            if (!isClickable || event.defaultPrevented) return;
            if (event.target !== event.currentTarget) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            // Shift+Enter opens the row's page instead
            if (event.shiftKey) return;
            event.preventDefault();
            event.currentTarget.click();
          }}
          data-state={row.getIsSelected() && 'selected'}
          className={cn(
            isClickable &&
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
            rowClassName?.(row),
            resolvedRowProps?.className,
          )}
        >
          {row.getVisibleCells().map((cell) => (
            <TableCell
              key={cell.id}
              className={cn(isLayoutLocked && 'overflow-hidden text-ellipsis', getCellClassName(cell))}
              style={getCellStyle(cell)}
            >
              {flexRender(cell.column.columnDef.cell, cell.getContext())}
            </TableCell>
          ))}
        </TableRow>
        {row.getIsExpanded() && renderSubComponent && renderSubComponent({ row })}
      </React.Fragment>
    );
  };

  const showInfiniteFooter =
    Boolean(infiniteScroll) &&
    !infiniteScroll?.hideFooter &&
    !isLoading &&
    (rows.length > 0 ||
      Boolean(infiniteScroll?.hasMore) ||
      Boolean(infiniteScroll?.isLoadingMore) ||
      Boolean(infiniteScroll?.error));
  const displayedTotal =
    infiniteScroll?.totalCount != null ? Math.max(rows.length, infiniteScroll.totalCount) : null;
  const format = (value: number) => formatNumber(value, language);

  return (
    <div ref={containerRef} className="space-y-4">
      {isGlobalFilterEnabled && (
        <Input
          autoFocus={autoFocusGlobalFilter}
          placeholder={globalFilterPlaceholder}
          value={globalFilter}
          onChange={(e) => {
            setGlobalFilter(e.target.value);
            table.setGlobalFilter(e.target.value);
          }}
          className="max-w-sm"
        />
      )}
      <div className={arrangementClasses[arrangement]}>
        <Table
          ref={tableRef}
          className={cn(isLayoutLocked && 'table-fixed')}
          style={
            lockedColumnLayout?.mode === 'pixel'
              ? { width: `${lockedColumnLayout.tableWidth}px` }
              : undefined
          }
        >
          {lockedColumnLayout && (
            <colgroup>
              {visibleLeafColumns.map((column, index) => (
                <col key={column.id} style={{ width: lockedColumnLayout.widths[index] }} />
              ))}
            </colgroup>
          )}
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  return (
                    <TableHead
                      key={header.id}
                      className={cn(isLayoutLocked && 'overflow-hidden text-ellipsis')}
                      style={getColumnStyle(header.column)}
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody ref={bodyRef} aria-busy={isLoading || infiniteScroll?.isLoadingMore || undefined}>
            {isLoading ? (
              Array.from({ length: LOADING_ROWS }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity.
                <TableRow key={index} className="hover:bg-transparent">
                  {table.getVisibleLeafColumns().map((column) => (
                    <TableCell key={column.id} style={getColumnStyle(column)}>
                      <Skeleton className="h-4 w-full max-w-40" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : rows.length ? (
              <>
                {topSummaryRow}
                {isVirtualized ? (
                  <>
                    {paddingTop > 0 && (
                      <tr aria-hidden="true" className="pointer-events-none border-0 hover:bg-transparent">
                        <td
                          colSpan={visibleColumnCount}
                          className="border-0 p-0"
                          style={{ height: `${paddingTop}px` }}
                        />
                      </tr>
                    )}
                    {virtualItems.map((virtualItem) => {
                      const row = rows[virtualItem.index];
                      return row ? renderRow(row, virtualItem.index) : null;
                    })}
                    {paddingBottom > 0 && (
                      <tr aria-hidden="true" className="pointer-events-none border-0 hover:bg-transparent">
                        <td
                          colSpan={visibleColumnCount}
                          className="border-0 p-0"
                          style={{ height: `${paddingBottom}px` }}
                        />
                      </tr>
                    )}
                  </>
                ) : (
                  rows.map((row) => renderRow(row))
                )}
                {summaryRow}
              </>
            ) : (
              <TableRow>
                <TableCell
                  colSpan={visibleColumnCount}
                  className="h-24 text-center text-muted-foreground"
                >
                  {t`No results.`}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {infiniteScroll && !isVirtualized && (
        <div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
      )}
      {showInfiniteFooter && infiniteScroll && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pt-1">
          <p className="text-table-head text-muted-foreground tabular-nums [text-transform:var(--table-head-transform)]">
            {displayedTotal !== null
              ? t`${format(rows.length)} of ${format(displayedTotal)}`
              : format(rows.length)}
            {infiniteScroll.note && ` · ${infiniteScroll.note}`}
          </p>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {infiniteScroll.error ? (
              <>
                <span className="text-destructive">{infiniteScroll.error}</span>
                <Button variant="outline" size="sm" onClick={infiniteScroll.onLoadMore}>
                  {t`Retry`}
                </Button>
              </>
            ) : infiniteScroll.isLoadingMore ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t`Loading more...`}
              </span>
            ) : infiniteScroll.hasMore ? (
              <Button variant="ghost" size="sm" onClick={infiniteScroll.onLoadMore}>
                {t`Load more`}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {keyboardNavigation && (
        <TableKeyboardHelp
          open={isKeyboardHelpOpen}
          onOpenChange={setIsKeyboardHelpOpen}
          shortcuts={shortcuts}
          canSelect={table.options.enableRowSelection !== false && table.getAllLeafColumns().some((column) => column.id === 'select')}
          hasFullPage={hasFullPage}
        />
      )}
    </div>
  );
}
