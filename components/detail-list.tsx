import { fieldLabelClassName } from '@core/components/form-section';
import { cn } from '@core/lib/utils';
import type { ReactNode } from 'react';

/**
 * A titled block in a detail view, such as "Details" or "Identifiers": a small
 * heading in the style of a field label, an optional action to its right, and
 * the content below.
 */
export function DetailSection({
  title,
  action,
  children,
  className,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={fieldLabelClassName}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A list of `DetailItem`s, label on the left and value on the right. */
export function DetailList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn('flex flex-col gap-2', className)}>{children}</dl>;
}

/**
 * One fact in a `DetailList`. `mono` sets the value in the monospace font, for
 * identifiers and other machine data. A long value is cut off; a string value
 * shows in full on hover.
 */
export function DetailItem({
  label,
  mono,
  children,
  className,
}: {
  label: ReactNode;
  mono?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3', className)}>
      <dt className="shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd
        className={cn('min-w-0 truncate text-right', mono ? 'font-mono text-xs' : 'text-sm')}
        title={typeof children === 'string' ? children : undefined}
      >
        {children}
      </dd>
    </div>
  );
}
