import { Sheet, SheetContent } from '@core/components/ui/sheet';
import { useIsLargeScreen } from '@core/hooks/use-media-query';
import { type UnsavedChangesPrompt, useUnsavedChanges } from '@core/hooks/use-unsaved-changes';
import { isInteractiveTarget } from '@core/lib/dom';
import type { ShownUnder } from '@core/lib/panel-filters';
import { panelAfterListChange } from '@core/lib/panel-filters';
import { cn } from '@core/lib/utils';
import {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import { type Location, useLocation, useNavigate, useSearchParams } from 'react-router';

// Marks a history entry that the panel added when it opened, so closing it
// can step back instead of adding another entry.
const OPENED_STATE_KEY = 'entityPanelOpened';

/** The entry the panel added: its path and its search parameters other than the panel's own. */
interface OpenedMarker {
  param: string;
  pathname: string;
  search: string;
}

function isOpenedMarker(value: unknown): value is OpenedMarker {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as OpenedMarker).param === 'string' &&
    typeof (value as OpenedMarker).pathname === 'string' &&
    typeof (value as OpenedMarker).search === 'string'
  );
}

function searchWithout(params: URLSearchParams | string, param: string) {
  const rest = new URLSearchParams(params);
  rest.delete(param);
  return rest.toString();
}

export interface EntityPanelOptions {
  /** The search parameter that holds the ID of the open item, such as `key` for `?key=…`. */
  param: string;
  /** Whether the open item has unsaved changes; switching or closing then asks first. */
  isDirty?: boolean;
  /** The wording of that question, when the default about unsaved changes does not fit. */
  dirtyPrompt?: UnsavedChangesPrompt;
  /** The item's own page. Below `lg`, opening an item goes there instead of to a drawer. */
  fullPageHref?: (id: string) => string;
  /**
   * The IDs of the rows the list shows once its search and filters apply, or
   * null while it loads. When a change of `filters` leaves the open item out
   * of them, the panel closes, unless it has unsaved changes. An item that is
   * only not on the page shown, such as one opened from a link, stays open.
   * IDs that are not rows, such as `new` for a form to create one, can be
   * listed to keep them open.
   */
  visibleIds?: readonly string[] | null;
  /**
   * The search and filters `visibleIds` were found with, in a form that is the
   * same for the same filters, such as their JSON. A list that loads them
   * passes the filters of the rows it has, not of the rows it is loading.
   */
  filters?: string;
}

export interface EntityPanelRowProps extends HTMLAttributes<HTMLElement> {
  'data-panel-row': string;
}

export interface EntityPanelController {
  param: string;
  /** The ID in the URL, or null when the panel is closed. */
  openId: string | null;
  isLargeScreen: boolean;
  /** Opens an item; `update` changes other search parameters in the same step. */
  open: (id: string, options?: { update?: (params: URLSearchParams) => void }) => void;
  /** Closes the panel; with `force`, without asking about unsaved changes, such as after deleting the item. */
  close: (options?: { force?: boolean }) => void;
  toggle: (id: string) => void;
  isOpen: (id: string) => boolean;
  /** For each row of the list: opens the item on click, and marks the open one. */
  rowProps: (id: string) => EntityPanelRowProps;
  /** Runs an action of the page that would drop unsaved changes, asking first. */
  guard: (action: () => void) => void;
  prompt: ReactNode;
  /** Where the focus goes once the panel has opened or closed; used by `EntityPanel`. */
  focusRequest: RefObject<FocusRequest | null>;
}

type FocusRequest = { target: 'title' } | { target: 'row'; id: string };

function rowSelector(param: string, id: string) {
  return `[data-panel-row="${CSS.escape(`${param}:${id}`)}"]`;
}

function readParam(location: Location, param: string) {
  return new URLSearchParams(location.search).get(param);
}

/**
 * The state of a list's side panel, kept in the URL as `?<param>=<id>`, for
 * `EntityPanel`. Opening an item from a closed panel adds a history entry, so
 * the back button closes it again; switching to another item replaces it.
 *
 * ```tsx
 * const panel = useEntityPanel({ param: 'label', isDirty });
 * const label = labels.find((entry) => entry.id === panel.openId);
 * <PageTemplate
 *   aside={
 *     <EntityPanel panel={panel}>
 *       {label && <LabelPanel label={label} onClose={() => panel.close()} />}
 *     </EntityPanel>
 *   }
 * >
 *   <DataTable rowProps={(row) => panel.rowProps(row.original.id)} … />
 * </PageTemplate>
 * ```
 */
export function useEntityPanel({
  param,
  isDirty = false,
  dirtyPrompt,
  fullPageHref,
  visibleIds = null,
  filters,
}: EntityPanelOptions): EntityPanelController {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isLargeScreen = useIsLargeScreen();
  const openId = searchParams.get(param);
  const focusRequest = useRef<FocusRequest | null>(null);
  const locationState = location.state as Record<string, unknown> | null;
  // Other code on the page, such as a table changing its page, replaces the
  // entry without keeping its state, so the marker is also kept here. Either
  // only counts while the rest of the URL is unchanged: stepping back would
  // otherwise also undo those changes.
  const pushedMarker = useRef<OpenedMarker | null>(null);
  const stateMarker = locationState?.[OPENED_STATE_KEY];
  const marker = isOpenedMarker(stateMarker) ? stateMarker : pushedMarker.current;
  const openedHere =
    openId !== null &&
    marker?.param === param &&
    marker.pathname === location.pathname &&
    marker.search === searchWithout(location.search, param);

  const { guard, runUnguarded, prompt, isPrompting } = useUnsavedChanges(isDirty, {
    prompt: dirtyPrompt,
    shouldBlock: useCallback(
      (current: Location, next: Location) =>
        current.pathname !== next.pathname || readParam(current, param) !== readParam(next, param),
      [param],
    ),
  });

  // A dismissal of the drawer that arrives while the question is showing, such
  // as the same Escape that answers it, must not ask again.
  const isPromptingRef = useRef(isPrompting);
  isPromptingRef.current = isPrompting;

  const setOpenId = useCallback(
    (id: string | null, mode: 'push' | 'replace', update?: (params: URLSearchParams) => void) => {
      // From the current URL rather than the rendered one, so changes made
      // just before in the same step, such as going back to the first page,
      // are kept.
      const next = new URLSearchParams(window.location.search);
      update?.(next);
      if (id === null) next.delete(param);
      else next.set(param, id);
      let state = locationState;
      if (mode === 'push') {
        const opened: OpenedMarker = {
          param,
          pathname: location.pathname,
          search: searchWithout(next, param),
        };
        pushedMarker.current = opened;
        state = { ...locationState, [OPENED_STATE_KEY]: opened };
      }
      setSearchParams(next, { replace: mode === 'replace', state, preventScrollReset: true });
    },
    [setSearchParams, param, locationState, location.pathname],
  );

  const open = useCallback(
    (id: string, options?: { update?: (params: URLSearchParams) => void }) => {
      if (id === openId && !options?.update) return;
      guard(() => {
        if (!isLargeScreen && fullPageHref) {
          navigate(fullPageHref(id), {
            state: { from: `${location.pathname}${location.search}` },
          });
          return;
        }
        focusRequest.current = { target: 'title' };
        setOpenId(id, openId === null ? 'push' : 'replace', options?.update);
      });
    },
    [openId, guard, isLargeScreen, fullPageHref, navigate, setOpenId],
  );

  const close = useCallback(
    (options?: { force?: boolean }) => {
      if (openId === null || isPromptingRef.current) return;
      const action = () => {
        focusRequest.current = { target: 'row', id: openId };
        if (openedHere) navigate(-1);
        else setOpenId(null, 'replace');
      };
      if (options?.force) runUnguarded(action);
      else guard(action);
    },
    [openId, guard, runUnguarded, openedHere, navigate, setOpenId],
  );

  const toggle = useCallback(
    (id: string) => (id === openId ? close() : open(id)),
    [openId, open, close],
  );

  const rowProps = useCallback(
    (id: string): EntityPanelRowProps => ({
      'data-panel-row': `${param}:${id}`,
      'aria-current': id === openId ? 'true' : undefined,
      className: cn('cursor-pointer', id === openId && 'bg-active hover:bg-active'),
      onClick: (event) => {
        if (isInteractiveTarget(event.target, event.currentTarget)) return;
        toggle(id);
      },
    }),
    [param, openId, toggle],
  );

  useEffect(() => {
    if (openId === null) pushedMarker.current = null;
  }, [openId]);

  // A search or filter that leaves the open item out of the list closes its
  // panel, which would otherwise show an item the list no longer has. The
  // entry is replaced rather than stepped back from, as the list's own state
  // may have changed since.
  const visibility =
    visibleIds === null ? 'loading' : openId !== null && !visibleIds.includes(openId) ? 'hidden' : 'shown';
  const shownUnder = useRef<ShownUnder | null>(null);
  useEffect(() => {
    const next = panelAfterListChange(shownUnder.current, { filters, openId, visibility });
    if (next.close && (isDirty || isPromptingRef.current)) {
      return;
    }

    shownUnder.current = next.shownUnder;
    if (next.close) {
      runUnguarded(() => setOpenId(null, 'replace'));
    }
  }, [filters, isDirty, openId, runUnguarded, setOpenId, visibility]);

  // Back to the row the panel was opened from, once the panel is gone. The
  // list may still be showing what it loads, so a row not there yet is looked
  // for once more after the next paint.
  useEffect(() => {
    const request = focusRequest.current;
    if (openId !== null || request?.target !== 'row') return;
    focusRequest.current = null;
    const focusRow = () => {
      const row = document.querySelector<HTMLElement>(rowSelector(param, request.id));
      if (!row) return false;
      row.focus({ preventScroll: true });
      return true;
    };
    if (focusRow()) return;
    const frame = requestAnimationFrame(() => focusRow());
    return () => cancelAnimationFrame(frame);
  }, [openId, param]);

  return {
    param,
    openId,
    isLargeScreen,
    open,
    close,
    toggle,
    isOpen: (id) => id === openId,
    rowProps,
    guard,
    prompt,
    focusRequest,
  };
}

/** Where the focus goes when the panel opens: a marked element, else the title. */
function initialFocusTarget(container: HTMLElement | null) {
  return (
    container?.querySelector<HTMLElement>('[data-panel-initial-focus]') ??
    container?.querySelector<HTMLElement>('[data-panel-title]') ??
    null
  );
}

/**
 * The host of a list's side panel, given as `PageTemplate`'s `aside`. On
 * large screens it shows its content beside the list; below `lg` in a drawer
 * as wide as the aside. Pass the content, usually a `SidePanel`, while an
 * item is open, and nothing otherwise.
 *
 * Opening an item moves the focus to the panel's title, or to the element
 * marked `data-panel-initial-focus`, such as the first field of a form to
 * create one; closing it moves the focus back to the item's row. With
 * `dismissible` off, the drawer does not close on Escape or a click beside
 * it, for content that cannot be brought back once the panel is gone.
 */
export function EntityPanel({
  panel,
  dismissible = true,
  children,
}: {
  panel: EntityPanelController;
  dismissible?: boolean;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hasContent = Boolean(children);
  const { focusRequest } = panel;

  useLayoutEffect(() => {
    if (!panel.isLargeScreen || !hasContent || focusRequest.current?.target !== 'title') return;
    const target = initialFocusTarget(containerRef.current);
    if (!target) return;
    focusRequest.current = null;
    target.focus({ preventScroll: true });
  });

  if (panel.isLargeScreen) {
    if (!hasContent) return panel.prompt;
    return (
      <div ref={containerRef} className="contents" data-entity-panel={panel.param}>
        {children}
        {panel.prompt}
      </div>
    );
  }

  return (
    <>
      <Sheet
        open={hasContent && panel.openId !== null}
        onOpenChange={(open) => {
          if (!open && dismissible) panel.close();
        }}
        disablePointerDismissal={!dismissible}
      >
        <SheetContent
          showCloseButton={false}
          className="gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:w-drawer"
          initialFocus={() => {
            focusRequest.current = null;
            return initialFocusTarget(containerRef.current) ?? true;
          }}
        >
          <div ref={containerRef} className="contents" data-entity-panel={panel.param}>
            {children}
          </div>
        </SheetContent>
      </Sheet>
      {panel.prompt}
    </>
  );
}
