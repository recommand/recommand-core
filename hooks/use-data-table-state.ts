import { useSearchParams } from "react-router-dom";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type {
  ColumnFiltersState,
  VisibilityState,
  PaginationState,
  SortingState,
  Updater,
} from "@tanstack/react-table";
import { useUserStore } from "@core/lib/user-store";
import {
  applyRememberedParams,
  paramsToRestore,
  readRememberedParams,
  writeRememberedParams,
  type RememberedParams,
} from "@core/lib/remembered-table-params";

interface StoredPreferences {
  columnVisibility: VisibilityState;
  /** The page size last chosen for this table, which a link's `limit` overrides. */
  pageSize?: number;
}

interface UseDataTableStateOptions {
  tableId: string;
  defaultLimit?: number;
  defaultSorting?: SortingState;
  defaultColumnVisibility?: VisibilityState;
  /** The column filters a list starts with, for filters that are not kept in the URL. */
  defaultColumnFilters?: ColumnFiltersState;
  /**
   * The column filters kept in the URL, by column ID, so a filtered list can be
   * shared and reloaded. A change replaces the current history entry rather
   * than adding one, so the back button does not undo it. Each chosen value is
   * a parameter of its own, such as `?status=failed` or
   * `?companyId=c_1&companyId=c_2`, and the filter's value is the list of them.
   * Other column filters last as long as the page.
   */
  urlFilters?: readonly string[];
  /**
   * Whether the table remembers its `urlFilters`, and its `rememberParams`,
   * for the next visit. Default true. A table that opens without any of them
   * in the URL, such as from a menu, gets the ones it last had in the active
   * team. A URL that has any of them, such as a shared link, is followed as it
   * is, and a table whose filters are cleared opens without them next time.
   */
  rememberFilters?: boolean;
  /** Other URL parameters remembered together with the filters, such as the tab a list is on. */
  rememberParams?: readonly string[];
}

const NO_URL_FILTERS: readonly string[] = [];
const NO_REMEMBER_PARAMS: readonly string[] = [];

function getLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The parameters in a signature that have a value. */
function paramsFromSignature(signature: string): RememberedParams {
  const params: RememberedParams = {};
  for (const [id, values] of JSON.parse(signature) as [string, string[]][]) {
    const kept = values.filter((value) => value !== "");
    if (kept.length > 0) params[id] = kept;
  }
  return params;
}

/** The filters in the URL, in the same form for equal parameters, so it can key a memo. */
function urlFilterSignature(params: URLSearchParams, ids: readonly string[]) {
  return JSON.stringify(ids.map((id) => [id, params.getAll(id)]));
}

function parseUrlFilters(signature: string): ColumnFiltersState {
  return (JSON.parse(signature) as [string, string[]][])
    .filter(([, values]) => values.length > 0)
    .map(([id, values]) => ({ id, value: values }));
}

/** A filter's value as the URL keeps it: a list of strings, empty when nothing is chosen. */
function filterValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (value === undefined || value === null || value === "") return [];
  return [String(value)];
}

export function useDataTableState(options: UseDataTableStateOptions) {
  const {
    tableId,
    defaultLimit = 10,
    defaultSorting = [],
    defaultColumnVisibility = {},
    defaultColumnFilters = [],
    urlFilters = NO_URL_FILTERS,
    rememberFilters = true,
    rememberParams = NO_REMEMBER_PARAMS,
  } = options;

  const [searchParams, setSearchParams] = useSearchParams();
  // React Router gives a new setter whenever the URL changes. Keeping one
  // here lets the setters below stay the same, so effects that depend on
  // them, such as a page's fetch, do not run again when a panel opens.
  const setSearchParamsRef = useRef(setSearchParams);
  setSearchParamsRef.current = setSearchParams;
  // Callers often pass a new array on each render.
  const urlFilterKey = urlFilters.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the IDs, not the array.
  const urlFilterIds = useMemo(() => [...urlFilters], [urlFilterKey]);
  const rememberKey = [...urlFilters, ...rememberParams].join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the IDs, not the arrays.
  const rememberIds = useMemo(() => [...new Set([...urlFilters, ...rememberParams])], [rememberKey]);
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
      setSearchParamsRef.current(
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
    []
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

  // Column filters: those in `urlFilters` live in the URL, the rest in memory
  const signature = urlFilterSignature(searchParams, urlFilterIds);
  const urlColumnFilters = useMemo(() => parseUrlFilters(signature), [signature]);
  const [localColumnFilters, setLocalColumnFiltersState] = useState<ColumnFiltersState>(() =>
    defaultColumnFilters.filter((filter) => !urlFilterIds.includes(filter.id))
  );
  const localColumnFiltersRef = useRef(localColumnFilters);
  const columnFilters = useMemo(
    () => [...urlColumnFilters, ...localColumnFilters],
    [urlColumnFilters, localColumnFilters]
  );

  // From the current URL rather than the rendered one, as with the other
  // parameters, so two changes in one event both count.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `searchParams` is only a fallback outside the browser.
  const setColumnFilters = useCallback(
    (updater: Updater<ColumnFiltersState>) => {
      const currentParams =
        typeof window === "undefined" ? searchParams : new URLSearchParams(window.location.search);
      const current = [
        ...parseUrlFilters(urlFilterSignature(currentParams, urlFilterIds)),
        ...localColumnFiltersRef.current,
      ];
      const next = typeof updater === "function" ? updater(current) : updater;

      const nextLocal = next.filter((filter) => !urlFilterIds.includes(filter.id));
      const isLocalChanged = JSON.stringify(nextLocal) !== JSON.stringify(localColumnFiltersRef.current);
      localColumnFiltersRef.current = nextLocal;
      setLocalColumnFiltersState(nextLocal);

      const nextParams = new URLSearchParams(currentParams);
      for (const id of urlFilterIds) nextParams.delete(id);
      for (const filter of next) {
        if (!urlFilterIds.includes(filter.id)) continue;
        for (const value of filterValues(filter.value)) nextParams.append(filter.id, value);
      }
      const isUrlChanged =
        urlFilterSignature(nextParams, urlFilterIds) !== urlFilterSignature(currentParams, urlFilterIds);
      if (!isUrlChanged && !isLocalChanged) {
        return;
      }

      updateSearchParams((params) => {
        for (const id of urlFilterIds) params.delete(id);
        for (const id of urlFilterIds) for (const value of nextParams.getAll(id)) params.append(id, value);
        // Another set of results starts on its first page
        params.delete("page");
      });
    },
    [urlFilterIds, updateSearchParams]
  );

  const [columnVisibility, setColumnVisibilityState] =
    useState<VisibilityState>(() => ({
      ...defaultColumnVisibility,
      ...loadPreferences().columnVisibility,
    }));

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
          columnVisibility,
          ...(pageSize !== defaultLimit ? { pageSize } : {}),
        })
      );
    } catch {
      // Ignore storage errors
    }
  }, [storageKey, columnVisibility, pageSize, defaultLimit]);

  // Remembered filters are kept per team, as a filter can name something,
  // such as a company or a label, that only exists in one team. They wait for
  // the signed-in user, which also settles the active team.
  const isUserLoaded = useUserStore((state) => state.user !== null);
  const rememberScope = useUserStore((state) => state.activeTeam?.id ?? "");
  const rememberSignature = urlFilterSignature(searchParams, rememberIds);
  const openedTableRef = useRef<string | null>(null);
  useEffect(() => {
    if (!rememberFilters || !isUserLoaded || rememberIds.length === 0) return;
    const current = paramsFromSignature(rememberSignature);
    // Only when the table opens. Switching teams keeps what is on screen,
    // which then counts as that team's last filters.
    if (openedTableRef.current !== tableId) {
      openedTableRef.current = tableId;
      const restore = paramsToRestore(
        current,
        readRememberedParams(getLocalStorage(), tableId, rememberScope, rememberIds)
      );
      if (restore) {
        updateSearchParams((params) => {
          applyRememberedParams(params, rememberIds, restore);
          params.delete("page");
        });
        // The restored URL is remembered once it renders
        return;
      }
    }
    writeRememberedParams(getLocalStorage(), tableId, rememberScope, current);
  }, [rememberFilters, isUserLoaded, rememberIds, rememberSignature, tableId, rememberScope, updateSearchParams]);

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

    // Column filters (URL-based for `urlFilters`, otherwise in memory)
    columnFilters,
    setColumnFilters,

    // Preferences (localStorage-based)
    columnVisibility,
    setColumnVisibility,

    /** Changes other parameters from the current URL, without a history entry. */
    updateSearchParams,

    // TanStack Table helpers
    paginationState,
    onPaginationChange,
  };
}
