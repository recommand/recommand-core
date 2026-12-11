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
import { cn } from '@core/lib/utils';
import { type ColumnDef, flexRender, type Table as TanstackTable } from '@tanstack/react-table';
import React, { useRef, useState } from 'react';
import { type RowShortcut, TableKeyboardHelp, useTableKeyboard } from './keyboard';

export type { RowShortcut } from './keyboard';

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
}: DataTableProps<TData, TValue>) {
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [isKeyboardHelpOpen, setIsKeyboardHelpOpen] = useState(false);
  // o opens a row's page through its first link, so the overview only
  // offers it when the rows have one.
  const [hasFullPage, setHasFullPage] = useState(false);
  const shortcuts = (typeof keyboardNavigation === 'object' && keyboardNavigation.shortcuts) || [];
  useTableKeyboard({
    enabled: Boolean(keyboardNavigation),
    bodyRef,
    table,
    shortcuts,
    onShowHelp: () => {
      setHasFullPage(bodyRef.current?.querySelector(':scope > tr[data-row-id] a[href]') != null);
      setIsKeyboardHelpOpen(true);
    },
  });
  const [globalFilter, setGlobalFilter] = useState('');
  const isGlobalFilterEnabled = enableGlobalFilter && table.getState().globalFilter !== undefined;
  const { t } = useTranslation();
  const getColumnStyle = (column: any) => {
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

  return (
    <div className="space-y-4">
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
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  return (
                    <TableHead key={header.id} style={getColumnStyle(header.column)}>
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody ref={bodyRef} aria-busy={isLoading || undefined}>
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
            ) : table.getRowModel().rows?.length ? (
              <>
                {topSummaryRow}
                {table.getRowModel().rows.map((row) => {
                  const resolvedRowProps = rowProps?.(row);
                  const isClickable = Boolean(resolvedRowProps?.onClick);

                  return (
                    <React.Fragment key={row.id}>
                      <TableRow
                        {...resolvedRowProps}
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
                            className={cn(getCellClassName(cell))}
                            style={getCellStyle(cell)}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                      {row.getIsExpanded() && renderSubComponent && renderSubComponent({ row })}
                    </React.Fragment>
                  );
                })}
                {summaryRow}
              </>
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center text-muted-foreground"
                >
                  {t`No results.`}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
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
