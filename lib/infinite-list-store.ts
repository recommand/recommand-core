import type { VirtualItem } from '@tanstack/react-virtual';
import { create } from 'zustand';

export interface DataTableVirtualSnapshot {
  scrollTop: number;
  scrollMargin: number;
  measurements: VirtualItem[];
}

export interface InfiniteListSnapshot<TItem = unknown> {
  queryKey: string;
  items: TItem[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount: number | null;
  virtual: DataTableVirtualSnapshot | null;
  search?: string;
}

interface InfiniteListStore {
  snapshots: Record<string, InfiniteListSnapshot>;
  saveSnapshot: <TItem>(listId: string, snapshot: InfiniteListSnapshot<TItem>) => void;
  updateVirtualSnapshot: (
    listId: string,
    queryKey: string,
    virtual: DataTableVirtualSnapshot,
  ) => void;
  patchItem: <TItem extends { id: string }>(
    listId: string,
    itemId: string,
    updater: (item: TItem) => TItem,
  ) => void;
  removeItem: (listId: string, itemId: string) => void;
  clearSnapshot: (listId: string) => void;
}

export const useInfiniteListStore = create<InfiniteListStore>((set) => ({
  snapshots: {},
  saveSnapshot: (listId, snapshot) => {
    set((state) => ({
      snapshots: {
        ...state.snapshots,
        [listId]: snapshot,
      },
    }));
  },
  updateVirtualSnapshot: (listId, queryKey, virtual) => {
    set((state) => {
      const current = state.snapshots[listId];
      if (!current || current.queryKey !== queryKey) {
        return state;
      }
      return {
        snapshots: {
          ...state.snapshots,
          [listId]: { ...current, virtual },
        },
      };
    });
  },
  patchItem: (listId, itemId, updater) => {
    set((state) => {
      const current = state.snapshots[listId];
      if (!current) return state;
      let changed = false;
      const items = current.items.map((item) => {
        if (typeof item === 'object' && item !== null && (item as { id?: unknown }).id === itemId) {
          changed = true;
          return updater(item as never);
        }
        return item;
      });
      if (!changed) return state;
      return {
        snapshots: {
          ...state.snapshots,
          [listId]: { ...current, items },
        },
      };
    });
  },
  removeItem: (listId, itemId) => {
    set((state) => {
      const current = state.snapshots[listId];
      if (!current) return state;
      const items = current.items.filter(
        (item) => !(typeof item === 'object' && item !== null && (item as { id?: unknown }).id === itemId),
      );
      if (items.length === current.items.length) return state;
      const virtual = current.virtual
        ? {
            ...current.virtual,
            measurements: current.virtual.measurements.filter((entry) => entry.key !== itemId),
          }
        : null;
      return {
        snapshots: {
          ...state.snapshots,
          [listId]: {
            ...current,
            items,
            virtual,
            totalCount: current.totalCount === null ? null : Math.max(0, current.totalCount - 1),
          },
        },
      };
    });
  },
  clearSnapshot: (listId) => {
    set((state) => {
      if (!(listId in state.snapshots)) return state;
      const { [listId]: _, ...rest } = state.snapshots;
      return { snapshots: rest };
    });
  },
}));

export function getInfiniteListSnapshot<TItem>(
  listId: string,
): InfiniteListSnapshot<TItem> | null {
  return (useInfiniteListStore.getState().snapshots[listId] as InfiniteListSnapshot<TItem> | undefined) ?? null;
}
