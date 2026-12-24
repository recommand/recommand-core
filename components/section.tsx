import { cn } from '@core/lib/utils';
import type { ReactNode } from 'react';

/**
 * A bordered block of a page, such as "Usage this month" or "Peppol
 * identifiers" on a detail page: a heading with an optional `action` on its
 * right (a link or a small button), an optional description, then the
 * content.
 */
export function Section({
  title,
  description,
  action,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('flex flex-col gap-3 rounded-lg border p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-base font-title">{title}</h2>
          {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}
