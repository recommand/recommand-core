import { Tabs, TabsList, TabsTrigger } from '@core/components/ui/tabs';
import { useTranslation } from '@core/hooks/use-translation';
import { formatNumber } from '@core/lib/number-format';
import { cn } from '@core/lib/utils';

export type FilterTabOption<T extends string> = {
  value: T;
  label: string;
  count?: number;
  /** The count asks for attention, such as failures. */
  attention?: boolean;
};

/**
 * The views of a list next to its search, such as "All 24 · Receiving 19 ·
 * Needs attention 3": a segmented control with a count after each label.
 */
export function FilterTabs<T extends string>({
  value,
  onValueChange,
  options,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: FilterTabOption<T>[];
  className?: string;
}) {
  const { language } = useTranslation();
  return (
    <Tabs value={value} onValueChange={(next) => onValueChange(next as T)} className={className}>
      <TabsList>
        {options.map((option) => (
          <TabsTrigger key={option.value} value={option.value} className="gap-1.5 font-normal">
            {option.label}
            {option.count !== undefined && (
              <span
                className={cn(
                  'text-xs tabular-nums text-muted-foreground',
                  option.attention && option.count > 0 && 'text-warning-foreground',
                )}
              >
                {formatNumber(option.count, language)}
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
