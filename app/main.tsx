import React, { useEffect, useMemo, useRef } from 'react'
import { toast, Toaster } from '../components/ui/sonner';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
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

const renderRoute = (r: typeof routes[number]) => {
    return (
        <Route
            key={r.route}
            path={r.route}
            element={r.LayoutComponent ? <r.LayoutComponent /> : null}
        >
            {r.PageComponent ? <Route index element={<r.PageComponent />} /> : null}
            {r.children.map((child) => renderRoute(child))}
        </Route>
    )
}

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
            render: ({ onComplete }) => <TeamNameOnboarding onComplete={onComplete} />,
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
        });

        registerMenuItem({
            id: 'footer.settings',
            title: t`Settings`,
            icon: Settings,
            href: '/team',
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
            title: t`Logout`,
            icon: LogOut,
            onClick: async () => {
                try {
                    await logout();
                    toast.success(t`Logged out successfully`);
                } catch (error) {
                    toast.error(t`Failed to log out`);
                }
            }
        });

    }, [logout, user, theme, setTheme, t, registerMenuGroup]);

    return <BrowserRouter>
        {children}
        <RouterInner />
        <Toaster />
    </BrowserRouter>;
}

function getPublicPaths(routeTree: typeof routes[number][]) {
    const publicPaths: string[] = [];
    for (const route of routeTree) {
        if (route.relativePath.startsWith("app/(public)/")) {
            publicPaths.push(route.route);
        }
        if (route.children.length > 0) {
            const childrenPaths = getPublicPaths(route.children);
            publicPaths.push(...childrenPaths);
        }
    }
    return publicPaths;
}

function TranslationLoader() {
    useTranslation();
    return null;
}

const RouterInner = () => {
    const { user, isLoading, fetchUser } = useUserStore();
    const location = useLocation();
    const navigate = useNavigate();

    const publicPaths = useMemo(() => getPublicPaths(routes), [routes]);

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
            if (!publicPaths.some(route => location.pathname.startsWith(route))) {
                console.log("Redirecting to login");
                const returnTo = `${location.pathname}${location.search}${location.hash}`;
                // After signing out, the next person to sign in starts at the dashboard
                navigate(hasBeenSignedIn.current || returnTo === "/" ? "/login" : `/login?${new URLSearchParams({ returnTo })}`);
            }
        }
    }, [user, isLoading]);

    return <>
        <TranslationLoader />
        <Routes>
            {routes.map((route) => renderRoute(route))}
        </Routes>
    </>
}
