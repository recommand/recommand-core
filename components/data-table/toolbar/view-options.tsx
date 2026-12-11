import { Button } from '@core/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@core/components/ui/dropdown-menu';
import { useTranslation } from '@core/hooks/use-translation';
import type { Table } from '@tanstack/react-table';
import { Settings2 } from 'lucide-react';

interface DataTableViewOptionsProps<TData> {
  table: Table<TData>;
}

export function DataTableViewOptions<TData>({ table }: DataTableViewOptionsProps<TData>) {
  const { t } = useTranslation();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="outline" className="ml-auto hidden font-normal lg:flex" />}
      >
        <Settings2 />
        {t`Columns`}
      </DropdownMenuTrigger>
      {/* As wide as the longest column name, as a select's list is */}
      <DropdownMenuContent align="end" className="w-max max-w-(--available-width)">
        <DropdownMenuLabel>{t`Toggle columns`}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {table
          .getAllColumns()
          .filter(
            (column) =>
              column.getCanHide() &&
              (typeof column.accessorFn !== 'undefined' || Boolean((column.columnDef.meta as { label?: string })?.label)),
          )
          .map((column) => {
            const displayName = (column.columnDef.meta as { label?: string })?.label ?? column.id;
            return (
              <DropdownMenuCheckboxItem
                key={column.id}
                checked={column.getIsVisible()}
                onCheckedChange={(value) => column.toggleVisibility(!!value)}
              >
                <span className="min-w-0 truncate">{displayName}</span>
              </DropdownMenuCheckboxItem>
            );
          })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
