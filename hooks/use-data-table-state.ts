import { useSearchParams } from "react-router-dom";
import { useState, useEffect, useCallback, useMemo } from "react";
import type {
  ColumnFiltersState,
  VisibilityState,
  PaginationState,
  SortingState,
  Updater,
} from "@tanstack/react-table";

interface StoredPreferences {
  columnFilters: ColumnFiltersState;
  columnVisibility: VisibilityState;
  /** The page size last chosen for this table, which a link's `limit` overrides. */
  pageSize?: number;
}

interface UseDataTableStateOptions {
  tableId: string;
  defaultLimit?: number;
  defaultSorting?: SortingState;
  defaultColumnVisibility?: VisibilityState;
  defaultColumnFilters?: ColumnFiltersState;
}

export function useDataTableState(options: UseDataTableStateOptions) {
  const {
    tableId,
    defaultLimit = 10,
    defaultSorting = [],
    defaultColumnVisibility = {},
    defaultColumnFilters = [],
  } = options;

  const [searchParams, setSearchParams] = useSearchParams();
  const storageKey = `datatable-${tableId}`;

  // Load preferences from localStorage (only on initial mount)
  const loadPreferences = useCallback((): Partial<StoredPreferences> => {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored ? JSON.parse(stored) : {};
    } catch {
      return {};
    }
  }, [storageKey]);

  const [pageSize, setPageSize] = useState<number>(() => {
    const stored = loadPreferences().pageSize;
    return typeof stored === "number" && stored > 0 ? stored : defaultLimit;
  });

  // URL-based pagination
  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(
    searchParams.get("limit") || String(pageSize),
    10
  );

  // React Router hands a functional update the parameters of the last render,
  // so a second update in the same event handler (a page that changes its own
  // filter parameter and then resets the page index, say) would undo the first.
  // The address bar is already current at that point, as the router writes it
  // synchronously, so every update here starts from it.
  const updateSearchParams = useCallback(
    (update: (params: URLSearchParams) => void) => {
      setSearchParams(
        (prev) => {
          const params =
            typeof window === "undefined"
              ? prev
              : new URLSearchParams(window.location.search);
          update(params);
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setPage = useCallback(
    (newPage: number) => {
      updateSearchParams((params) => {
        if (newPage === 1) {
          params.delete("page");
        } else {
          params.set("page", String(newPage));
        }
      });
    },
    [updateSearchParams]
  );

  const setLimit = useCallback(
    (newLimit: number) => {
      setPageSize(newLimit);
      updateSearchParams((params) => {
        params.delete("limit");
        params.delete("page"); // Reset to page 1 when limit changes
      });
    },
    [updateSearchParams]
  );

  // URL-based sorting (supports multiple columns: sort=col1.asc,col2.desc)
  const sortingState: SortingState = useMemo(() => {
    const sort = searchParams.get("sort");
    if (sort) {
      return sort.split(",").map((part) => {
        const lastDot = part.lastIndexOf(".");
        if (lastDot === -1) return { id: part, desc: false };
        const id = part.slice(0, lastDot);
        const dir = part.slice(lastDot + 1);
        return { id, desc: dir === "desc" };
      });
    }
    return defaultSorting;
  }, [searchParams, defaultSorting]);

  const onSortingChange = useCallback(
    (updater: Updater<SortingState>) => {
      const newSorting =
        typeof updater === "function" ? updater(sortingState) : updater;

      updateSearchParams((params) => {
        if (newSorting.length > 0) {
          params.set(
            "sort",
            newSorting
              .map((s) => `${s.id}.${s.desc ? "desc" : "asc"}`)
              .join(",")
          );
        } else {
          params.delete("sort");
        }
      });
    },
    [updateSearchParams, sortingState]
  );

  // localStorage-based preferences
  const [columnFilters, setColumnFiltersState] = useState<ColumnFiltersState>(
    () => loadPreferences().columnFilters ?? defaultColumnFilters
  );

  const [columnVisibility, setColumnVisibilityState] =
    useState<VisibilityState>(() => ({
      ...defaultColumnVisibility,
      ...loadPreferences().columnVisibility,
    }));

  // Wrap setters to handle TanStack's Updater type
  const setColumnFilters = useCallback(
    (updater: Updater<ColumnFiltersState>) => {
      setColumnFiltersState((prev) =>
        typeof updater === "function" ? updater(prev) : updater
      );
    },
    []
  );

  const setColumnVisibility = useCallback(
    (updater: Updater<VisibilityState>) => {
      setColumnVisibilityState((prev) =>
        typeof updater === "function" ? updater(prev) : updater
      );
    },
    []
  );

  // Save preferences to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          columnFilters,
          columnVisibility,
          ...(pageSize !== defaultLimit ? { pageSize } : {}),
        })
      );
    } catch {
      // Ignore storage errors
    }
  }, [storageKey, columnFilters, columnVisibility, pageSize, defaultLimit]);

  // TanStack Table compatible pagination state
  const paginationState: PaginationState = useMemo(
    () => ({
      pageIndex: page - 1,
      pageSize: limit,
    }),
    [page, limit]
  );

  // TanStack's Updater is either the next state or a function of the current
  // one. The table itself passes functions; pages pass a plain state, such as
  // to go back to the first page when a filter changes.
  const onPaginationChange = useCallback(
    (updater: Updater<PaginationState>) => {
      const newState =
        typeof updater === "function"
          ? updater({ pageIndex: page - 1, pageSize: limit })
          : updater;
      if (newState.pageIndex + 1 !== page) {
        setPage(newState.pageIndex + 1);
      }
      if (newState.pageSize !== limit) {
        setLimit(newState.pageSize);
      }
    },
    [page, limit, setPage, setLimit]
  );

  return {
    // Pagination (URL-based)
    page,
    setPage,
    limit,
    setLimit,

    // Sorting (URL-based)
    sortingState,
    onSortingChange,

    // Preferences (localStorage-based)
    columnFilters,
    setColumnFilters,
    columnVisibility,
    setColumnVisibility,

    // TanStack Table helpers
    paginationState,
    onPaginationChange,
  };
}
