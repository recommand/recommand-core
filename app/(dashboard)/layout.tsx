import { AppSidebar } from '@core/components/app-sidebar';
import { SidebarInset, SidebarProvider } from '@core/components/ui/sidebar';
import { useSidebarOpen } from '@core/hooks/use-sidebar-open';
import { useUser } from '@core/hooks/user';
import { useUncompletedOnboardingSteps } from '@core/lib/onboarding-store';
import { useIsNamingNewTeam } from '@core/lib/new-team-store';
import NewTeamName from '@core/components/onboarding/new-team';
import { useUIConfig } from '@core/lib/ui-config-store';
import { useEffect } from 'react';
import { Outlet } from 'react-router';
import Onboarding from './onboarding';
import { useBanners } from '@core/lib/banner-store';
import { trackRecentTeams } from '@core/lib/recent-teams';

export default function Layout() {
  const sidebarOpen = useSidebarOpen();
  // Leaving or deleting a team goes back to the team used before it.
  useEffect(() => {
    trackRecentTeams();
  }, []);
  const user = useUser();
  const onboardingSteps = useUncompletedOnboardingSteps();
  const isNamingNewTeam = useIsNamingNewTeam();
  // One of the theme's sidebar themes, set by the app through the
  // `sidebar.theme` UI config; without it the sidebar takes the theme's default.
  const sidebarTheme = useUIConfig<string | undefined>('sidebar.theme', undefined);
  const banners = useBanners();

  if (user && isNamingNewTeam) {
    return <NewTeamName />;
  }

  if (user && onboardingSteps.length > 0) {
    return <Onboarding step={onboardingSteps[0]} />;
  }

  return (
    <SidebarProvider {...sidebarOpen} theme={sidebarTheme}>
      <AppSidebar />
      <SidebarInset>
        {banners.map(({ id, component: Banner }) => <Banner key={id} />)}
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
}
