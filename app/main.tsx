import React, { createContext, useContext, useEffect, useRef } from 'react'
import { toast, Toaster } from '../components/ui/sonner';
import { createBrowserRouter, createRoutesFromElements, Outlet, Route, useLocation, useNavigate } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { routes } from 'virtual:recommand-file-based-router'
import './index.css'
import { useMenuItemActions } from '@core/lib/menu-store';
import { useTranslation } from '@core/hooks/use-translation';
import { KeyRound, LogOut, Moon, Settings, Sun, User } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useUserStore } from '@core/lib/user-store';
import { useOnboardingActions } from '@core/lib/onboarding-store';
import { CORE_ONBOARDING_STEPS } from '@core/lib/onboarding-steps';
import TeamNameOnboarding from '@core/components/onboarding/team-name';
import { RouteError } from '@core/components/route-error';
import { SETTINGS_MENU_PREFIX } from '@core/components/settings-tabs';
import { isPublicPath } from '@core/lib/public-paths';

const renderRoute = (r: typeof routes[number]) => {
    return (
        <Route
            key={r.route}
            path={r.route}
            element={r.LayoutComponent ? <r.LayoutComponent /> : null}
        >
            {r.PageComponent ? <Route index element={<r.PageComponent />} errorElement={<RouteError />} /> : null}
            {r.children.map((child) => renderRoute(child))}
            {r.NotFoundComponent ? <Route path="*" element={<r.NotFoundComponent />} errorElement={<RouteError />} /> : null}
        </Route>
    )
}

// The other apps' entrypoints, rendered inside the router so they can use it.
const EntrypointsContext = createContext<React.ReactNode>(null);

function Root() {
    return <>
        {useContext(EntrypointsContext)}
        <RouterInner />
        <Toaster />
    </>;
}

// A data router, rather than <BrowserRouter>, so pages can hold off
// navigation while they have unsaved changes (useBlocker).
let router: ReturnType<typeof createBrowserRouter> | null = null;
function getRouter() {
    router ??= createBrowserRouter(
        createRoutesFromElements(
            <Route element={<Root />} errorElement={<RouteError />}>
                {routes.map((route) => renderRoute(route))}
            </Route>
        )
    );
    return router;
}

// Hot reloading this module creates a new router; the old one stops listening to history.
import.meta.hot?.dispose(() => {
    router?.dispose();
    router = null;
});

export default function Main({ children }: { children: React.ReactNode }) {
    const { registerMenuItem, registerMenuGroup } = useMenuItemActions();
    const { registerOnboardingStep } = useOnboardingActions();
    const logout = useUserStore(state => state.logout);
    const user = useUserStore(state => state.user);
    const { theme, setTheme } = useTheme();
    const { t } = useTranslation();

    useEffect(() => {
        // Signing up creates a team with a placeholder name; naming it comes
        // before every other step.
        registerOnboardingStep({
            id: CORE_ONBOARDING_STEPS.TEAM_NAME,
            scope: 'team',
            order: -3,
            title: t`Name your team`,
            description: t`Your team holds your companies, API keys and members.`,
            summary: t`Teams hold companies, keys and members`,
            requiredPermissions: ['core.team.manage'],
            render: ({ onComplete }) => <TeamNameOnboarding onComplete={onComplete} />,
            checklist: { title: t`Create your team`, Detail: TeamNameChecklistDetail },
        });
    }, [registerOnboardingStep, t]);

    useEffect(() => {

        // Tools for integrating with the API. Apps add their own items to
        // this group; other groups take an order around it.
        registerMenuGroup({
            id: 'developer',
            title: t`Developer`,
            order: 20,
        });

        registerMenuItem({
            id: 'developer.api_keys',
            groupId: 'developer',
            title: t`API keys`,
            icon: KeyRound,
            href: '/api-keys',
            order: 0,
            requiredPermission: 'core.api_keys.read',
        });

        registerMenuItem({
            id: 'footer.settings',
            title: t`Settings`,
            icon: Settings,
            href: '/team',
        });

        // The first page of the settings area; apps add their own after it. It names
        // the team for every member, and leaves out what they have no permission for.
        registerMenuItem({
            id: `${SETTINGS_MENU_PREFIX}team`,
            title: t`Team`,
            href: '/team',
            order: 0,
        });

        // Only those who manage the team may read its roles
        registerMenuItem({
            id: `${SETTINGS_MENU_PREFIX}roles`,
            title: t`Roles`,
            href: '/team/roles',
            order: 5,
            requiredPermission: 'core.team.manage',
        });

        registerMenuItem({
            id: 'user.session.account',
            title: t`Account`,
            icon: User,
            href: '/account',
        });

        registerMenuItem({
            id: 'user.session.theme',
            title: theme === 'dark' ? t`Light mode` : t`Dark mode`,
            icon: theme === 'dark' ? Sun : Moon,
            onClick: () => {
                setTheme(theme === 'dark' ? 'light' : 'dark');
            }
        });

        registerMenuItem({
            id: 'user.session.logout',
            title: t`Sign out`,
            icon: LogOut,
            onClick: async () => {
                try {
                    await logout();
                    toast.success(t`Signed out`);
                } catch (error) {
                    toast.error(t`Failed to sign out`);
                }
            }
        });

    }, [logout, user, theme, setTheme, t, registerMenuGroup]);

    return <EntrypointsContext.Provider value={children}>
        <RouterProvider router={getRouter()} />
    </EntrypointsContext.Provider>;
}

function TranslationLoader() {
    useTranslation();
    return null;
}

const RouterInner = () => {
    const { user, isLoading, fetchUser } = useUserStore();
    const location = useLocation();
    const navigate = useNavigate();

    useEffect(() => {
        // On mount, get the current user
        fetchUser();
    }, [])

    const hasBeenSignedIn = useRef(false);
    if (user) {
        hasBeenSignedIn.current = true;
    }

    useEffect(() => {
        if (!isLoading && !user) {
            // If not on a public route, redirect to login
            if (!isPublicPath(location.pathname)) {
                console.log("Redirecting to login");
                const returnTo = `${location.pathname}${location.search}${location.hash}`;
                // After signing out, the next person to sign in starts at the dashboard
                navigate(hasBeenSignedIn.current || returnTo === "/" ? "/login" : `/login?${new URLSearchParams({ returnTo })}`);
            }
        }
    }, [user, isLoading]);

    return <>
        <TranslationLoader />
        <Outlet />
    </>
}

// The team's name, under its step in the checklist on the overview.
function TeamNameChecklistDetail({ teamId }: { teamId: string }) {
    const name = useUserStore((state) => state.teams.find((team) => team.id === teamId)?.name);
    return name ?? null;
}
