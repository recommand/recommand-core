import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@core/components/ui/dialog';
import { Kbd, KbdGroup } from '@core/components/ui/kbd';
import { useTranslation } from '@core/hooks/use-translation';
import { isDialogOpen, isTypingTarget } from '@core/lib/dom';
import type { Row, Table } from '@tanstack/react-table';
import { type RefObject, useEffect, useRef } from 'react';

/** A key that acts on the current row of a list, such as `u` for read or unread. */
export interface RowShortcut<TData> {
  key: string;
  /** What the key does, for the overview of shortcuts. */
  label: string;
  run: (row: Row<TData>) => void;
}

/** Marks the search field of a list, which `/` moves the focus to. */
export const TABLE_SEARCH_ATTRIBUTE = 'data-table-search';

/** Whether a menu or list of options is open, which then owns the arrow keys. */
function isPopupOpen() {
  return document.querySelector('[role="menu"], [role="listbox"]') !== null;
}

/**
 * Moves through a list with the keyboard:
 *
 * - ↑ and ↓, or k and j, go to the previous and next row; with the row's side
 *   panel open, the panel follows;
 * - Enter opens the row, as a click does, and Escape closes its panel;
 * - o, or Shift+Enter, opens the row's page through its first link;
 * - x selects the row through its checkbox;
 * - / goes to the search field, and ? shows these keys.
 *
 * Keys are left alone while the focus is in a field or a dialog or menu is
 * open, and with a modifier other than Shift. With the focus on a control
 * inside a row, such as its menu button, ↑ and ↓ still go to the next or
 * previous row itself.
 */
export function useTableKeyboard<TData>({
  enabled,
  bodyRef,
  table,
  shortcuts,
  onShowHelp,
  scrollToIndex,
}: {
  enabled: boolean;
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  table: Table<TData>;
  shortcuts: RowShortcut<TData>[];
  onShowHelp: () => void;
  scrollToIndex?: (index: number) => void;
}) {
  // The latest values, so the listener is added once
  const latest = useRef({ table, shortcuts, onShowHelp, scrollToIndex });
  latest.current = { table, shortcuts, onShowHelp, scrollToIndex };

  useEffect(() => {
    if (!enabled) return;
    // Keys go to the list after the focused element had its turn, except with
    // the focus on a control inside a row: ↑ and ↓ then go to the list first,
    // as a menu button would otherwise open its menu on ↓.
    const onKeyDown = (event: KeyboardEvent, phase: 'capture' | 'bubble') => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target) || isDialogOpen() || isPopupOpen()) return;
      const body = bodyRef.current;
      if (!body) return;

      const domRows = Array.from(body.querySelectorAll<HTMLElement>(':scope > tr[data-row-id]'));
      const active = document.activeElement;
      const openDomIndex = domRows.findIndex((row) => row.getAttribute('aria-current') === 'true');
      const focusDomIndex = domRows.findIndex((row) => active !== null && row.contains(active));
      const isOnControlInRow = focusDomIndex !== -1 && active !== domRows[focusDomIndex];
      const isMove = ['ArrowDown', 'ArrowUp', 'j', 'k'].includes(event.key);
      if ((phase === 'capture') !== (isOnControlInRow && isMove)) return;
      const domIndex = focusDomIndex !== -1 ? focusDomIndex : openDomIndex;
      const current = domIndex === -1 ? null : domRows[domIndex];
      const { table, shortcuts, onShowHelp, scrollToIndex } = latest.current;
      const modelRows = table.getRowModel().rows;
      const currentRowId = current?.dataset.rowId;
      const modelIndex =
        currentRowId !== undefined ? modelRows.findIndex((row) => row.id === currentRowId) : -1;
      const hasOpenPanel = openDomIndex !== -1;

      const activateRow = (target: HTMLElement) => {
        // A row that cannot be clicked has no place in the tab order, but can
        // still take the focus
        if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
        // With a panel open it shows the next row, as a click does; otherwise
        // the focus moves, and Enter opens the row
        if (hasOpenPanel) target.click();
        else target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
      };

      const moveToIndex = (targetModelIndex: number) => {
        event.preventDefault();
        // So a control in the row, such as a menu button, does not act on it too
        if (phase === 'capture') event.stopPropagation();
        const targetRow = modelRows[targetModelIndex];
        if (!targetRow) return;
        const selector = `:scope > tr[data-row-id="${CSS.escape(targetRow.id)}"]`;
        const target = body.querySelector<HTMLElement>(selector);
        if (target) {
          activateRow(target);
          return;
        }
        if (!scrollToIndex) return;
        scrollToIndex(targetModelIndex);
        requestAnimationFrame(() => {
          const mounted = bodyRef.current?.querySelector<HTMLElement>(selector);
          if (mounted) activateRow(mounted);
        });
      };

      switch (event.key) {
        case 'ArrowDown':
        case 'j':
          if (modelRows.length > 0) {
            moveToIndex(
              modelIndex === -1 ? 0 : Math.min(modelIndex + 1, modelRows.length - 1),
            );
          }
          return;
        case 'ArrowUp':
        case 'k':
          if (modelRows.length > 0) {
            moveToIndex(Math.max(modelIndex - 1, 0));
          }
          return;
        case 'o':
        case 'Enter': {
          if (event.key === 'Enter' && !event.shiftKey) return;
          const link = current?.querySelector<HTMLAnchorElement>('a[href]');
          if (!link) return;
          event.preventDefault();
          link.click();
          return;
        }
        case 'x': {
          const checkbox = current?.querySelector<HTMLElement>('[role="checkbox"], input[type="checkbox"]');
          if (!checkbox) return;
          event.preventDefault();
          checkbox.click();
          return;
        }
        case '/': {
          const search = document.querySelector<HTMLElement>(`[${TABLE_SEARCH_ATTRIBUTE}]`);
          if (!search) return;
          event.preventDefault();
          search.focus();
          return;
        }
        case '?':
          event.preventDefault();
          onShowHelp();
          return;
      }

      const shortcut = shortcuts.find((entry) => entry.key === event.key);
      const rowId = current?.dataset.rowId;
      if (!shortcut || rowId === undefined) return;
      event.preventDefault();
      shortcut.run(table.getRow(rowId));
    };
    const onCapture = (event: KeyboardEvent) => onKeyDown(event, 'capture');
    const onBubble = (event: KeyboardEvent) => onKeyDown(event, 'bubble');
    window.addEventListener('keydown', onCapture, { capture: true });
    window.addEventListener('keydown', onBubble);
    return () => {
      window.removeEventListener('keydown', onCapture, { capture: true });
      window.removeEventListener('keydown', onBubble);
    };
  }, [enabled, bodyRef]);
}

/** The keys a list takes, shown with ?. */
export function TableKeyboardHelp<TData>({
  open,
  onOpenChange,
  shortcuts,
  canSelect,
  hasFullPage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcuts: RowShortcut<TData>[];
  canSelect: boolean;
  /** Whether rows link to a page of their own, which o opens. */
  hasFullPage: boolean;
}) {
  const { t } = useTranslation();
  const entries: { keys: string[][]; label: string }[] = [
    { keys: [['↑'], ['↓']], label: t`Previous or next row` },
    { keys: [['k'], ['j']], label: t`Previous or next row` },
    { keys: [['Enter']], label: t`Open the row` },
    ...(hasFullPage ? [{ keys: [['o'], ['Shift', 'Enter']], label: t`Open the full page` }] : []),
    { keys: [['Esc']], label: t`Close the panel` },
    ...(canSelect ? [{ keys: [['x']], label: t`Select the row` }] : []),
    ...shortcuts.map((shortcut) => ({ keys: [[shortcut.key]], label: shortcut.label })),
    { keys: [['/']], label: t`Search` },
    { keys: [['?']], label: t`Show these shortcuts` },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t`Keyboard shortcuts`}</DialogTitle>
          <DialogDescription>{t`In this list while the focus is not in a field.`}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2.5">
          {entries.map((entry) => (
            <div key={`${entry.keys.flat().join('+')}-${entry.label}`} className="contents">
              <dt className="flex items-center gap-1.5">
                {entry.keys.map((combo, index) => (
                  <span key={combo.join('+')} className="flex items-center gap-1.5">
                    {index > 0 && <span className="text-xs text-muted-foreground">{t`or`}</span>}
                    <KbdGroup>
                      {combo.map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                      ))}
                    </KbdGroup>
                  </span>
                ))}
              </dt>
              <dd className="text-sm">{entry.label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
