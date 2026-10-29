import { useIsLargeScreen } from '@core/hooks/use-media-query';
import { useEffect, useState } from 'react';

const SIDEBAR_STATE_KEY = 'sidebar_state';

// The sidebar's open state, remembered across reloads and shared by every
// layout that renders a `SidebarProvider`. Spread the result into it.
export function useSidebarOpen() {
  const [open, setOpen] = useState(() => localStorage.getItem(SIDEBAR_STATE_KEY) !== 'closed');
  // Below the large breakpoint the sidebar starts as icons, so the page keeps
  // room for its content. Opening it there lasts until the window grows or
  // shrinks past the breakpoint, and is not remembered as the user's choice.
  const isLargeScreen = useIsLargeScreen();
  const [isOpenOnSmallScreen, setIsOpenOnSmallScreen] = useState(false);
  useEffect(() => {
    setIsOpenOnSmallScreen(false);
  }, [isLargeScreen]);

  return {
    open: isLargeScreen ? open : isOpenOnSmallScreen,
    onOpenChange: (next: boolean) => {
      if (!isLargeScreen) {
        setIsOpenOnSmallScreen(next);
        return;
      }
      localStorage.setItem(SIDEBAR_STATE_KEY, next ? 'open' : 'closed');
      setOpen(next);
    },
  };
}
