import { beforeEach, describe, expect, it } from 'bun:test';
import { getInfiniteListSnapshot, useInfiniteListStore } from '../lib/infinite-list-store';

interface TestDoc {
  id: string;
  read: boolean;
}

describe('infinite-list-store', () => {
  beforeEach(() => {
    useInfiniteListStore.getState().clearSnapshot('documents');
  });

  it('saves and updates virtual snapshot only when queryKey matches', () => {
    useInfiniteListStore.getState().saveSnapshot<TestDoc>('documents', {
      queryKey: 'team1:all',
      items: [
        { id: 'doc_1', read: false },
        { id: 'doc_2', read: false },
      ],
      nextCursor: 'cur_1',
      hasMore: true,
      totalCount: 50,
      virtual: null,
      search: 'acme',
    });

    const snapshot = {
      scrollTop: 1240,
      scrollMargin: 270,
      measurements: [{ index: 0, key: 'doc_1', start: 270, size: 53, end: 323, lane: 0 }],
    };
    useInfiniteListStore.getState().updateVirtualSnapshot('documents', 'team1:all', snapshot);
    expect(getInfiniteListSnapshot<TestDoc>('documents')?.virtual).toEqual(snapshot);

    // Mismatched query key must not overwrite the newer snapshot.
    useInfiniteListStore.getState().updateVirtualSnapshot('documents', 'team1:failed', {
      scrollTop: 300,
      scrollMargin: 270,
      measurements: [],
    });
    expect(getInfiniteListSnapshot<TestDoc>('documents')?.virtual).toEqual(snapshot);
  });

  it('patches and removes items while keeping totalCount and measurements in sync', () => {
    useInfiniteListStore.getState().saveSnapshot<TestDoc>('documents', {
      queryKey: 'team1:all',
      items: [
        { id: 'doc_1', read: false },
        { id: 'doc_2', read: false },
      ],
      nextCursor: 'cur_1',
      hasMore: true,
      totalCount: 10,
      virtual: {
        scrollTop: 500,
        scrollMargin: 270,
        measurements: [
          { index: 0, key: 'doc_1', start: 270, size: 53, end: 323, lane: 0 },
          { index: 1, key: 'doc_2', start: 323, size: 53, end: 376, lane: 0 },
        ],
      },
    });

    useInfiniteListStore
      .getState()
      .patchItem<TestDoc>('documents', 'doc_1', (item) => ({ ...item, read: true }));
    expect(getInfiniteListSnapshot<TestDoc>('documents')?.items).toEqual([
      { id: 'doc_1', read: true },
      { id: 'doc_2', read: false },
    ]);

    useInfiniteListStore.getState().removeItem('documents', 'doc_2');
    const afterRemove = getInfiniteListSnapshot<TestDoc>('documents');
    expect(afterRemove?.items).toEqual([{ id: 'doc_1', read: true }]);
    expect(afterRemove?.totalCount).toBe(9);
    expect(afterRemove?.virtual?.measurements.map((m) => m.key)).toEqual(['doc_1']);

    // Removing a non-existent ID does not change totalCount.
    useInfiniteListStore.getState().removeItem('documents', 'doc_missing');
    expect(getInfiniteListSnapshot<TestDoc>('documents')?.totalCount).toBe(9);
  });
});
