import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import { type ReactNode, useEffect } from 'react';

/**
 * The detail of what is selected in a list, for `PageTemplate`'s `aside`: a
 * head with an `eyebrow` (such as a status), the title and a `subtitle`, then
 * the content, and the `footer` with its actions kept at the bottom.
 *
 * Escape closes the panel, unless the focus is in a field or a dialog is open.
 */
export function SidePanel({
  eyebrow,
  title,
  subtitle,
  onClose,
  footer,
  children,
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className={cn('flex min-h-full flex-col', className)}>
      <div className="flex flex-col gap-2 border-b px-6 pt-6 pb-5">
        <div className="flex min-h-5 items-center justify-between gap-3">
          <div className="min-w-0 text-xs font-medium">{eyebrow}</div>
          <button
            type="button"
            className="-mr-1 rounded-sm px-1 text-xs text-muted-foreground uppercase hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={onClose}
            aria-label={t`Close`}
            title={t`Close`}
          >
            Esc
          </button>
        </div>
        <h2 className="text-xl font-semibold tracking-tight text-balance">{title}</h2>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      <div className="flex flex-1 flex-col gap-6 px-6 py-6">{children}</div>
      {footer && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background px-6 py-4">
          {footer}
        </div>
      )}
    </div>
  );
}
