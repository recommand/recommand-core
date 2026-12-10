import { useCallback, useSyncExternalStore } from 'react';

/** Whether a CSS media query matches, updated as the window changes. */
export function useMediaQuery(query: string, serverValue = false) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** The `lg` breakpoint, from where `PageTemplate` shows its `aside`. */
export const LARGE_SCREEN_QUERY = '(min-width: 1024px)';

/** Whether the screen is wide enough for `PageTemplate`'s `aside`. */
export function useIsLargeScreen() {
  return useMediaQuery(LARGE_SCREEN_QUERY, true);
}
