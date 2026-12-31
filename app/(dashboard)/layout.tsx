import { AppSidebar } from '@core/components/app-sidebar';
import { SidebarInset, SidebarProvider } from '@core/components/ui/sidebar';
import { ChooseLogin, useHasToChooseLogin } from '@core/components/two-factor/choose-login';
import { TwoFactorRequired, useIsTwoFactorMissing } from '@core/components/two-factor/two-factor-required';
import { useTeamFromLink } from '@core/hooks/use-team-from-link';
import { useActiveTeam, useUser } from '@core/hooks/user';
import { useUncompletedOnboardingSteps } from '@core/lib/onboarding-store';
import { useIsNamingNewTeam } from '@core/lib/new-team-store';
import NewTeamName from '@core/components/onboarding/new-team';
import { useUIConfig } from '@core/lib/ui-config-store';
import { useIsLargeScreen } from '@core/hooks/use-media-query';
import { useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import Onboarding from './onboarding';
import { useBanners } from '@core/lib/banner-store';
import { trackRecentTeams } from '@core/lib/recent-teams';

export default function Layout() {
  const defaultOpen = localStorage.getItem('sidebar_state') !== 'closed';
  const [open, setOpen] = useState(defaultOpen);
  // Below the large breakpoint the sidebar starts as icons, so the page keeps
  // room for its content. Opening it there lasts until the window grows or
  // shrinks past the breakpoint, and is not remembered as the user's choice.
  const isLargeScreen = useIsLargeScreen();
  const [isOpenOnSmallScreen, setIsOpenOnSmallScreen] = useState(false);
  useEffect(() => {
    setIsOpenOnSmallScreen(false);
  }, [isLargeScreen]);
  // Leaving or deleting a team goes back to the team used before it.
  useEffect(() => {
    trackRecentTeams();
  }, []);
  const user = useUser();
  const onboardingSteps = useUncompletedOnboardingSteps();
  const isNamingNewTeam = useIsNamingNewTeam();
  const activeTeam = useActiveTeam();
  const isTwoFactorMissing = useIsTwoFactorMissing();
  const hasToChooseLogin = useHasToChooseLogin();
  // One of the theme's sidebar themes, set by the app through the
  // `sidebar.theme` UI config; without it the sidebar takes the theme's default.
  const sidebarTheme = useUIConfig<string | undefined>('sidebar.theme', undefined);
  const banners = useBanners();
  const isSwitchingTeam = useTeamFromLink();

  // Before anything else: until then, a new account can't be logged in to again
  if (hasToChooseLogin) {
    return <ChooseLogin />;
  }

  if (user && isNamingNewTeam) {
    return <NewTeamName />;
  }

  // Before the onboarding steps, whose requests the server refuses too
  if (activeTeam && isTwoFactorMissing) {
    return <TwoFactorRequired team={activeTeam} />;
  }

  if (user && onboardingSteps.length > 0) {
    return <Onboarding step={onboardingSteps[0]} />;
  }

  return (
    <SidebarProvider
      defaultOpen={defaultOpen}
      open={isLargeScreen ? open : isOpenOnSmallScreen}
      theme={sidebarTheme}
      onOpenChange={(open) => {
        if (!isLargeScreen) {
          setIsOpenOnSmallScreen(open);
          return;
        }
        localStorage.setItem('sidebar_state', open ? 'open' : 'closed');
        setOpen(open);
      }}
    >
      <AppSidebar />
      <SidebarInset>
        {banners.map(({ id, component: Banner }) => <Banner key={id} />)}
        {!isSwitchingTeam && <Outlet />}
      </SidebarInset>
    </SidebarProvider>
  );
}
