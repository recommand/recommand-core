import { cn } from '@core/lib/utils';
import type { ReactNode } from 'react';

/**
 * A short explanation below a list, such as how labels or API keys work: a
 * small heading over a few titled points side by side.
 */
export function InfoStrip({
  title,
  items,
  className,
}: {
  title: ReactNode;
  items: { title: ReactNode; description: ReactNode }[];
  className?: string;
}) {
  return (
    <aside className={cn('flex flex-col gap-2 rounded-lg bg-muted px-5 py-4', className)}>
      <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-3 sm:gap-6">
        {items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the items are a fixed list.
          <div key={index} className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">{item.title}</span>
            <span className="text-foreground/80">{item.description}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
