import { describe, expect, it } from 'bun:test';
import {
  computeLockedColumnLayout,
  computeRestoredScrollTop,
  computeVirtualWindowPadding,
  shouldLoadMoreRows,
} from '../components/data-table/virtual';

describe('computeVirtualWindowPadding', () => {
  it('returns zero padding when no virtual items are rendered', () => {
    expect(computeVirtualWindowPadding([], 2000, 240)).toEqual({
      paddingTop: 0,
      paddingBottom: 0,
    });
  });

  it('subtracts scrollMargin from virtual item bounds', () => {
    const items = [
      { start: 240, end: 298 },
      { start: 298, end: 356 },
    ];
    expect(computeVirtualWindowPadding(items, 580, 240)).toEqual({
      paddingTop: 0,
      paddingBottom: 464,
    });
  });

  it('computes top and bottom spacers for a middle viewport window', () => {
    const scrollMargin = 200;
    const items = [
      { start: scrollMargin + 500, end: scrollMargin + 550 },
      { start: scrollMargin + 550, end: scrollMargin + 600 },
    ];
    expect(computeVirtualWindowPadding(items, 2000, scrollMargin)).toEqual({
      paddingTop: 500,
      paddingBottom: 1400,
    });
  });

  it('clamps negative values to zero when scrollMargin shifts transiently', () => {
    const items = [{ start: 100, end: 2500 }];
    expect(computeVirtualWindowPadding(items, 2000, 200)).toEqual({
      paddingTop: 0,
      paddingBottom: 0,
    });
  });
});

describe('shouldLoadMoreRows', () => {
  const base = {
    hasMore: true,
    isLoading: false,
    isLoadingMore: false,
    hasError: false,
    totalLoadedRows: 50,
    lastRenderedIndex: 40,
    thresholdRows: 10,
  };

  it('triggers when last rendered index enters the threshold window', () => {
    expect(shouldLoadMoreRows({ ...base, lastRenderedIndex: 39 })).toBe(true);
    expect(shouldLoadMoreRows({ ...base, lastRenderedIndex: 49 })).toBe(true);
  });

  it('does not trigger before entering the threshold window', () => {
    expect(shouldLoadMoreRows({ ...base, lastRenderedIndex: 38 })).toBe(false);
  });

  it('does not trigger while loading, errored, empty, or at the end', () => {
    expect(shouldLoadMoreRows({ ...base, hasMore: false })).toBe(false);
    expect(shouldLoadMoreRows({ ...base, isLoading: true })).toBe(false);
    expect(shouldLoadMoreRows({ ...base, isLoadingMore: true })).toBe(false);
    expect(shouldLoadMoreRows({ ...base, hasError: true })).toBe(false);
    expect(shouldLoadMoreRows({ ...base, totalLoadedRows: 0, lastRenderedIndex: 0 })).toBe(false);
    expect(shouldLoadMoreRows({ ...base, lastRenderedIndex: null })).toBe(false);
  });
});

describe('computeLockedColumnLayout', () => {
  it('uses percentage widths when columns fit inside the container', () => {
    expect(computeLockedColumnLayout([100, 300, 100], 500)).toEqual({
      mode: 'percent',
      widths: ['20%', '60%', '20%'],
    });
  });

  it('uses pixel widths when the table overflows horizontally', () => {
    expect(computeLockedColumnLayout([120, 400, 380], 600)).toEqual({
      mode: 'pixel',
      tableWidth: 900,
      widths: ['120px', '400px', '380px'],
    });
  });

  it('returns null for empty or unmeasured columns', () => {
    expect(computeLockedColumnLayout([], 500)).toBeNull();
    expect(computeLockedColumnLayout([100, 0, 200], 500)).toBeNull();
  });
});

describe('computeRestoredScrollTop', () => {
  it('preserves exact scrollTop when scrollMargin is unchanged or still in the header', () => {
    expect(computeRestoredScrollTop(0, 270, 270)).toBe(0);
    expect(computeRestoredScrollTop(120, 270, 310)).toBe(120);
    expect(computeRestoredScrollTop(1270, 270, 270)).toBe(1270);
  });

  it('compensates for scrollMargin differences once scrolled into the table body', () => {
    expect(computeRestoredScrollTop(1270, 270, 310)).toBe(1310);
    expect(computeRestoredScrollTop(1270, 270, 230)).toBe(1230);
  });
});
