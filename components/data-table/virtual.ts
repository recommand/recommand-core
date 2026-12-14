import type { DataTableVirtualSnapshot } from '@core/lib/infinite-list-store';
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type { DataTableVirtualSnapshot };

export interface DataTableVirtualizationOptions {
  /** Estimated height of a row in pixels before DOM measurement. Defaults to 56. */
  estimateRowHeight?: number;
  /** Number of extra rows rendered above and below the viewport. Defaults to 10. */
  overscan?: number;
  /**
   * Explicit scroll container. When omitted, the table attaches to the nearest
   * vertically scrollable ancestor (such as `SidebarInset`), or `window`.
   */
  scrollElement?: HTMLElement | null;
  /**
   * Previously captured virtualizer snapshot (scroll position, scrollMargin,
   * and measured row heights) to restore exact scroll position on Back navigation.
   */
  initialSnapshot?: DataTableVirtualSnapshot | null;
  /** Called right before unmount (and on scroll) with the latest virtualizer snapshot. */
  onSnapshotChange?: (snapshot: DataTableVirtualSnapshot) => void;
}

export interface DataTableInfiniteScrollOptions {
  /** Whether more rows can be loaded. */
  hasMore: boolean;
  /** Whether the next batch is currently loading. */
  isLoadingMore: boolean;
  /** Called when the user approaches the bottom of the loaded rows. */
  onLoadMore: () => void;
  /** Total matching items on the server, if known. Shown in the status footer. */
  totalCount?: number | null;
  /** Error message from the last failed batch; stops auto-loading and offers Retry. */
  error?: string | null;
  /** Number of rows before the end at which to prefetch the next batch. Defaults to 10. */
  thresholdRows?: number;
  /** Optional short note shown after the count in the footer. */
  note?: string;
  /** Hide the built-in status footer when the caller renders its own. */
  hideFooter?: boolean;
}

export interface VirtualPadding {
  paddingTop: number;
  paddingBottom: number;
}

export type LockedColumnLayout =
  | { mode: 'percent'; widths: string[] }
  | { mode: 'pixel'; tableWidth: number; widths: string[] };

/**
 * Turns measured header cell widths into stable `<col>` widths for a
 * `table-layout: fixed` virtualized table. Uses percentages when the table
 * fits inside its container (preventing rounding-induced horizontal scrollbars)
 * and exact pixel widths when the table intentionally overflows horizontally.
 */
export function computeLockedColumnLayout(
  cellWidths: readonly number[],
  containerWidth: number,
): LockedColumnLayout | null {
  if (cellWidths.length === 0) return null;
  const totalWidth = cellWidths.reduce((sum, width) => sum + width, 0);
  if (totalWidth <= 0 || cellWidths.some((width) => width <= 0)) return null;

  if (containerWidth > 0 && totalWidth <= containerWidth + 1) {
    return {
      mode: 'percent',
      widths: cellWidths.map((width) => `${(width / totalWidth) * 100}%`),
    };
  }

  return {
    mode: 'pixel',
    tableWidth: Math.round(totalWidth * 100) / 100,
    widths: cellWidths.map((width) => `${Math.round(width * 100) / 100}px`),
  };
}

const DEFAULT_ESTIMATE_ROW_HEIGHT = 56;
const DEFAULT_OVERSCAN = 10;
const DEFAULT_THRESHOLD_ROWS = 10;
const INITIAL_VIEWPORT_RECT = { width: 0, height: 800 };

/**
 * Computes top and bottom spacer heights for a virtualized `<tbody>` whose
 * items are positioned relative to an outer scroll container with `scrollMargin`.
 */
export function computeVirtualWindowPadding(
  virtualItems: readonly { start: number; end: number }[],
  totalSize: number,
  scrollMargin: number,
): VirtualPadding {
  if (virtualItems.length === 0) {
    return { paddingTop: 0, paddingBottom: 0 };
  }
  const firstStart = virtualItems[0].start - scrollMargin;
  const lastEnd = virtualItems[virtualItems.length - 1].end - scrollMargin;
  return {
    paddingTop: Math.max(0, firstStart),
    paddingBottom: Math.max(0, totalSize - lastEnd),
  };
}

/**
 * Decides whether a virtualized infinite-scroll list should request its next batch.
 */
export function shouldLoadMoreRows({
  hasMore,
  isLoading,
  isLoadingMore,
  hasError,
  totalLoadedRows,
  lastRenderedIndex,
  thresholdRows,
}: {
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasError: boolean;
  totalLoadedRows: number;
  lastRenderedIndex: number | null;
  thresholdRows: number;
}): boolean {
  if (!hasMore || isLoading || isLoadingMore || hasError) return false;
  if (totalLoadedRows === 0 || lastRenderedIndex === null) return false;
  return lastRenderedIndex >= totalLoadedRows - 1 - Math.max(0, thresholdRows);
}

/**
 * Finds the nearest vertically scrollable ancestor of `element`, or `null` when
 * the page scrolls on `window`. Skips `overflow-x: auto` wrappers that do not
 * constrain vertical height (whose computed `overflow-y` also becomes `auto`).
 */
export function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (typeof window === 'undefined' || !element) return null;
  let current = element.parentElement;
  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (overflowY === 'scroll') {
      return current;
    }
    if (overflowY === 'auto') {
      const isInsetScrollArea = current.matches('[data-slot="sidebar-inset"]');
      const hasVerticalOverflow = current.scrollHeight > current.clientHeight + 1;
      const hasVerticalConstraint =
        style.maxHeight !== 'none' ||
        (style.height !== 'auto' && current.clientHeight > 0 && current.clientHeight <= window.innerHeight);
      if (isInsetScrollArea || hasVerticalOverflow || hasVerticalConstraint) {
        return current;
      }
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Adjusts a saved `scrollTop` for any difference between the saved and current
 * `scrollMargin` (for example if a header or toolbar height differed slightly
 * on remount), keeping the same row aligned at the top of the viewport.
 */
export function computeRestoredScrollTop(
  savedScrollTop: number,
  savedScrollMargin: number | undefined,
  currentScrollMargin: number,
): number {
  if (savedScrollTop <= 0) return 0;
  if (savedScrollMargin === undefined || savedScrollTop <= savedScrollMargin) {
    return savedScrollTop;
  }
  return Math.max(0, currentScrollMargin + (savedScrollTop - savedScrollMargin));
}

function measureScrollMargin(
  listElement: HTMLElement | null,
  scrollElement: HTMLElement | null,
): number {
  if (typeof window === 'undefined' || !listElement) return 0;
  const listTop = listElement.getBoundingClientRect().top;
  if (scrollElement) {
    const scrollTop = scrollElement.getBoundingClientRect().top;
    return Math.max(0, Math.round(listTop - scrollTop + scrollElement.scrollTop));
  }
  return Math.max(0, Math.round(listTop + window.scrollY));
}

export function useDataTableVirtualizer({
  enabled,
  count,
  getItemKey,
  containerRef,
  bodyRef,
  options,
  scrollResetKey,
}: {
  enabled: boolean;
  count: number;
  getItemKey: (index: number) => string | number;
  containerRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  options: DataTableVirtualizationOptions | undefined;
  scrollResetKey?: string | number;
}) {
  const explicitScrollElement = options?.scrollElement;
  const estimateRowHeight = options?.estimateRowHeight ?? DEFAULT_ESTIMATE_ROW_HEIGHT;
  const overscan = options?.overscan ?? DEFAULT_OVERSCAN;
  const initialSnapshotRef = useRef<DataTableVirtualSnapshot | null>(
    options?.initialSnapshot ?? null,
  );
  const onSnapshotChangeRef = useRef(options?.onSnapshotChange);
  onSnapshotChangeRef.current = options?.onSnapshotChange;

  const [detectedScrollElement, setDetectedScrollElement] = useState<HTMLElement | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const scrollElement =
    explicitScrollElement !== undefined ? explicitScrollElement : detectedScrollElement;
  const [scrollMargin, setScrollMargin] = useState(
    () => initialSnapshotRef.current?.scrollMargin ?? 0,
  );
  const scrollMarginRef = useRef(scrollMargin);
  scrollMarginRef.current = scrollMargin;

  const updateLayout = useCallback(() => {
    if (!enabled) return;
    const nextScrollElement =
      explicitScrollElement !== undefined
        ? explicitScrollElement
        : findScrollContainer(containerRef.current);
    if (explicitScrollElement === undefined) {
      setDetectedScrollElement((prev) => (prev === nextScrollElement ? prev : nextScrollElement));
    }
    const nextMargin = measureScrollMargin(bodyRef.current, nextScrollElement);
    scrollMarginRef.current = nextMargin;
    setScrollMargin((prev) => (Math.abs(prev - nextMargin) <= 1 ? prev : nextMargin));
    setLayoutReady(true);
  }, [enabled, explicitScrollElement, containerRef, bodyRef]);

  const updateScrollMargin = useCallback(() => {
    if (!enabled) return;
    const next = measureScrollMargin(bodyRef.current, scrollElement);
    scrollMarginRef.current = next;
    setScrollMargin((prev) => (Math.abs(prev - next) <= 1 ? prev : next));
  }, [enabled, bodyRef, scrollElement]);

  useLayoutEffect(() => {
    if (!enabled) return;
    updateLayout();
  }, [enabled, updateLayout]);

  useLayoutEffect(() => {
    if (!enabled || !layoutReady) return;
    updateScrollMargin();
  }, [enabled, layoutReady, updateScrollMargin, count]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const onResize = () => {
      updateLayout();
    };
    window.addEventListener('resize', onResize, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        updateScrollMargin();
      });
      if (containerRef.current?.parentElement) {
        observer.observe(containerRef.current.parentElement);
      }
      if (scrollElement) {
        observer.observe(scrollElement);
      }
    }
    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [enabled, updateLayout, updateScrollMargin, containerRef, scrollElement]);

  const prevResetKeyRef = useRef(scrollResetKey);
  useEffect(() => {
    if (prevResetKeyRef.current === scrollResetKey) return;
    prevResetKeyRef.current = scrollResetKey;
    if (!enabled || typeof window === 'undefined') return;
    const targetTop = Math.max(0, scrollMargin - 64);
    if (scrollElement) {
      if (scrollElement.scrollTop > scrollMargin) {
        scrollElement.scrollTo({ top: targetTop });
      }
    } else if (window.scrollY > scrollMargin) {
      window.scrollTo({ top: targetTop });
    }
  }, [scrollResetKey, enabled, scrollElement, scrollMargin]);

  const estimateSize = useCallback(() => estimateRowHeight, [estimateRowHeight]);
  const getScrollElement = useCallback(() => scrollElement, [scrollElement]);

  const useElementMode = enabled && layoutReady && scrollElement !== null;
  const useWindowMode = enabled && layoutReady && scrollElement === null;

  const targetInitialScrollTop = initialSnapshotRef.current
    ? computeRestoredScrollTop(
        initialSnapshotRef.current.scrollTop,
        initialSnapshotRef.current.scrollMargin,
        scrollMargin,
      )
    : 0;
  const initialMeasurementsCache = initialSnapshotRef.current?.measurements;

  const elementVirtualizer = useVirtualizer<HTMLElement, HTMLTableRowElement>({
    count: useElementMode ? count : 0,
    enabled: useElementMode,
    getScrollElement,
    estimateSize,
    overscan,
    scrollMargin,
    getItemKey,
    initialRect: INITIAL_VIEWPORT_RECT,
    initialOffset: targetInitialScrollTop,
    initialMeasurementsCache,
  });

  const windowVirtualizer = useWindowVirtualizer<HTMLTableRowElement>({
    count: useWindowMode ? count : 0,
    enabled: useWindowMode,
    estimateSize,
    overscan,
    scrollMargin,
    getItemKey,
    initialRect: INITIAL_VIEWPORT_RECT,
    initialOffset: targetInitialScrollTop,
    initialMeasurementsCache,
  });

  const activeVirtualizerRef = useRef<
    typeof elementVirtualizer | typeof windowVirtualizer | null
  >(null);
  activeVirtualizerRef.current = useElementMode
    ? elementVirtualizer
    : useWindowMode
      ? windowVirtualizer
      : null;

  const restoredInitialScrollRef = useRef(false);
  useLayoutEffect(() => {
    if (
      !enabled ||
      !layoutReady ||
      restoredInitialScrollRef.current ||
      targetInitialScrollTop <= 0 ||
      count === 0 ||
      typeof window === 'undefined'
    ) {
      return;
    }
    restoredInitialScrollRef.current = true;
    const apply = () => {
      if (scrollElement) {
        if (Math.abs(scrollElement.scrollTop - targetInitialScrollTop) > 1) {
          scrollElement.scrollTop = targetInitialScrollTop;
        }
      } else if (Math.abs(window.scrollY - targetInitialScrollTop) > 1) {
        window.scrollTo({ top: targetInitialScrollTop });
      }
    };
    apply();
    const frame = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(frame);
  }, [enabled, layoutReady, targetInitialScrollTop, count, scrollElement]);

  // Capture exact scroll position, scrollMargin, and measured row heights right
  // before unmount (while the DOM is still live) so Back navigation restores
  // without row-height drift.
  useLayoutEffect(() => {
    if (!enabled || !layoutReady || typeof window === 'undefined') return;
    const capture = () => {
      const virtualizer = activeVirtualizerRef.current;
      if (!virtualizer) return;
      const top = scrollElement ? scrollElement.scrollTop : window.scrollY;
      onSnapshotChangeRef.current?.({
        scrollTop: top,
        scrollMargin: scrollMarginRef.current,
        measurements: virtualizer.takeSnapshot(),
      });
    };
    const target: HTMLElement | Window = scrollElement ?? window;
    target.addEventListener('scroll', capture, { passive: true });
    return () => {
      capture();
      target.removeEventListener('scroll', capture);
    };
  }, [enabled, layoutReady, scrollElement]);

  const virtualItems = useElementMode
    ? elementVirtualizer.getVirtualItems()
    : useWindowMode
      ? windowVirtualizer.getVirtualItems()
      : [];
  const totalSize = useElementMode
    ? elementVirtualizer.getTotalSize()
    : useWindowMode
      ? windowVirtualizer.getTotalSize()
      : 0;
  const activeScrollMargin = useElementMode
    ? elementVirtualizer.options.scrollMargin
    : useWindowMode
      ? windowVirtualizer.options.scrollMargin
      : 0;

  const { paddingTop, paddingBottom } = enabled
    ? computeVirtualWindowPadding(virtualItems, totalSize, activeScrollMargin)
    : { paddingTop: 0, paddingBottom: 0 };

  const measureElement = useCallback(
    (node: HTMLTableRowElement | null) => {
      if (useElementMode) {
        elementVirtualizer.measureElement(node);
      } else if (useWindowMode) {
        windowVirtualizer.measureElement(node);
      }
    },
    [useElementMode, useWindowMode, elementVirtualizer, windowVirtualizer],
  );

  const scrollToIndex = useCallback(
    (index: number) => {
      if (useElementMode) {
        elementVirtualizer.scrollToIndex(index, { align: 'auto' });
      } else if (useWindowMode) {
        windowVirtualizer.scrollToIndex(index, { align: 'auto' });
      }
    },
    [useElementMode, useWindowMode, elementVirtualizer, windowVirtualizer],
  );

  return {
    scrollElement,
    virtualItems,
    paddingTop,
    paddingBottom,
    measureElement,
    scrollToIndex,
  };
}

/**
 * Measures the table's natural column widths once real rows mount, then locks
 * them with `table-layout: fixed` so virtualized rows entering and leaving the
 * DOM never shift columns while scrolling. Automatically re-measures when the
 * visible columns or the table container's width changes (for example on window
 * resize or when opening a side panel).
 */
export function useLockedTableColumns({
  enabled,
  tableRef,
  columnSignature,
  columnCount,
  hasRows,
}: {
  enabled: boolean;
  tableRef: RefObject<HTMLTableElement | null>;
  columnSignature: string;
  columnCount: number;
  hasRows: boolean;
}): LockedColumnLayout | null {
  const [layout, setLayout] = useState<LockedColumnLayout | null>(null);
  const [measureVersion, setMeasureVersion] = useState(0);
  const lastContainerWidthRef = useRef<number | null>(null);

  // Unlock and re-measure when virtualization toggles, visible columns change,
  // or rows become available for the first time.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional trigger on signature/availability changes.
  useLayoutEffect(() => {
    setLayout(null);
  }, [enabled, columnSignature, hasRows, measureVersion]);

  // Watch the table's scroll container width (e.g. sidebar toggle, aside panel, resize).
  useEffect(() => {
    if (!enabled || typeof ResizeObserver === 'undefined') return;
    const container = tableRef.current?.parentElement;
    if (!container) return;

    lastContainerWidthRef.current = Math.round(container.clientWidth);
    const observer = new ResizeObserver(() => {
      const nextWidth = Math.round(container.clientWidth);
      if (nextWidth <= 0 || nextWidth === lastContainerWidthRef.current) return;
      lastContainerWidthRef.current = nextWidth;
      setMeasureVersion((version) => version + 1);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [enabled, tableRef]);

  // Synchronously measure rendered header widths before paint, then lock them.
  useLayoutEffect(() => {
    if (!enabled || !hasRows || layout !== null) return;
    const tableEl = tableRef.current;
    if (!tableEl) return;

    const headerCells = Array.from(
      tableEl.querySelectorAll<HTMLTableCellElement>('thead tr:last-child > th'),
    );
    if (headerCells.length !== columnCount || columnCount === 0) return;

    const cellWidths = headerCells.map((cell) => cell.getBoundingClientRect().width);
    const containerWidth = tableEl.parentElement?.clientWidth ?? 0;
    const nextLayout = computeLockedColumnLayout(cellWidths, containerWidth);
    if (nextLayout) {
      setLayout(nextLayout);
    }
  }, [enabled, hasRows, layout, tableRef, columnCount]);

  return enabled && hasRows ? layout : null;
}

export function useInfiniteScrollTrigger({
  infiniteScroll,
  isLoading,
  isVirtualized,
  totalLoadedRows,
  lastRenderedIndex,
  scrollElement,
  sentinelRef,
}: {
  infiniteScroll: DataTableInfiniteScrollOptions | undefined;
  isLoading: boolean;
  isVirtualized: boolean;
  totalLoadedRows: number;
  lastRenderedIndex: number | null;
  scrollElement: HTMLElement | null;
  sentinelRef: RefObject<HTMLDivElement | null>;
}) {
  const requestedForCountRef = useRef<number | null>(null);
  const wasLoadingMoreRef = useRef(false);

  const hasMore = infiniteScroll?.hasMore ?? false;
  const isLoadingMore = infiniteScroll?.isLoadingMore ?? false;
  const hasError = Boolean(infiniteScroll?.error);
  const thresholdRows = infiniteScroll?.thresholdRows ?? DEFAULT_THRESHOLD_ROWS;
  const onLoadMore = infiniteScroll?.onLoadMore;

  // Reset the in-flight guard once loading finishes or the row count moves on.
  useEffect(() => {
    if (wasLoadingMoreRef.current && !isLoadingMore) {
      requestedForCountRef.current = null;
    }
    wasLoadingMoreRef.current = isLoadingMore;
  }, [isLoadingMore]);

  useEffect(() => {
    requestedForCountRef.current = null;
  }, [totalLoadedRows, hasMore]);

  // Virtualized mode: trigger based on the rendered virtual range.
  useEffect(() => {
    if (!infiniteScroll || !isVirtualized || !onLoadMore) return;
    if (requestedForCountRef.current === totalLoadedRows) return;
    if (
      shouldLoadMoreRows({
        hasMore,
        isLoading,
        isLoadingMore,
        hasError,
        totalLoadedRows,
        lastRenderedIndex,
        thresholdRows,
      })
    ) {
      requestedForCountRef.current = totalLoadedRows;
      onLoadMore();
    }
  }, [
    infiniteScroll,
    isVirtualized,
    onLoadMore,
    hasMore,
    isLoading,
    isLoadingMore,
    hasError,
    totalLoadedRows,
    lastRenderedIndex,
    thresholdRows,
  ]);

  // Non-virtualized mode: trigger with an IntersectionObserver on the sentinel.
  useEffect(() => {
    if (!infiniteScroll || isVirtualized || !onLoadMore) return;
    if (!hasMore || isLoading || isLoadingMore || hasError) return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (requestedForCountRef.current === totalLoadedRows) return;
        requestedForCountRef.current = totalLoadedRows;
        onLoadMore();
      },
      {
        root: scrollElement,
        rootMargin: '400px 0px',
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    infiniteScroll,
    isVirtualized,
    onLoadMore,
    hasMore,
    isLoading,
    isLoadingMore,
    hasError,
    totalLoadedRows,
    scrollElement,
    sentinelRef,
  ]);
}
