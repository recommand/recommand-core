import { useTranslation } from '@core/hooks/use-translation';
import { isDialogOpen, isTypingTarget } from '@core/lib/dom';
import { cn } from '@core/lib/utils';
import { type ReactNode, useEffect } from 'react';

/**
 * The detail of what is selected in a list, for `PageTemplate`'s `aside`
 * (through `EntityPanel`): a head with an `eyebrow` (such as a status), the
 * title and a `subtitle`, then the content, and the actions at the bottom.
 *
 * The actions follow one order: `footer` holds the main action first, then
 * the others, as small buttons (`size="sm"`); `footerEnd` holds a destructive
 * action, which sits apart at the right.
 *
 * Escape closes the panel, unless the focus is in a field or a dialog is
 * open, and the "Esc" button in the head does the same. With `closeOnEscape`
 * off, neither is there: the content offers its own way out, for content that
 * cannot be brought back once the panel is gone.
 */
export function SidePanel({
  eyebrow,
  title,
  subtitle,
  onClose,
  closeOnEscape = true,
  footer,
  footerEnd,
  children,
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  closeOnEscape?: boolean;
  footer?: ReactNode;
  footerEnd?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!closeOnEscape) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isTypingTarget(event.target) || isDialogOpen()) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, closeOnEscape]);

  return (
    <div className={cn('flex min-h-full flex-col', className)}>
      <div className="flex flex-col gap-2 border-b px-6 pt-6 pb-5">
        <div className="flex min-h-5 items-center justify-between gap-3">
          <div className="min-w-0 text-xs font-medium">{eyebrow}</div>
          {closeOnEscape && (
            <button
              type="button"
              className="-mr-1 rounded-sm px-1 text-xs text-muted-foreground uppercase hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={onClose}
              aria-label={t`Close`}
              aria-keyshortcuts="Escape"
              title={t`Close`}
            >
              Esc
            </button>
          )}
        </div>
        <h2
          tabIndex={-1}
          data-panel-title=""
          className="text-xl font-semibold tracking-tight text-balance outline-none"
        >
          {title}
        </h2>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      <div className="flex flex-1 flex-col gap-6 px-6 py-6">{children}</div>
      {(footer || footerEnd) && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background px-6 py-4">
          {footer}
          {footerEnd && <div className="ml-auto flex items-center gap-2">{footerEnd}</div>}
        </div>
      )}
    </div>
  );
}
