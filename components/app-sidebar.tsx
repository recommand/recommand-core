import { NavMain } from '@core/components/nav-main';
import { NavUser } from '@core/components/nav-user';
import { isSettingsPath, useSettingsPages } from '@core/components/settings-tabs';
import { TeamSwitcher } from '@core/components/team-switcher';
import { ButtonLink } from '@core/components/ui/button';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from '@core/components/ui/sidebar';
import { useTranslation } from '@core/hooks/use-translation';
import {
  type MenuItem,
  type MenuItemAction,
  useMenuGroups,
  useMenuItems,
} from '@core/lib/menu-store';
import { useUIConfig } from '@core/lib/ui-config-store';
import { useUserStore } from '@core/lib/user-store';
import { appIdentity } from '@recommand/lib/app-identity-client';
import type { LucideIcon } from 'lucide-react';
import { LogIn } from 'lucide-react';
import type * as React from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

// An item is active on its own page and on the pages below it, such as a
// record opened from its list. The root path only matches itself.
const isCurrent = (href: string | undefined, currentPath: string) =>
  !!href && (href === currentPath || (href !== '/' && currentPath.startsWith(`${href}/`)));

const buildMenuItems = (menuItems: MenuItem[], currentPath: string, prefix: string) => {
  return menuItems
    .filter((item) => item.id.startsWith(prefix))
    .reduce(
      (acc, item) => {
        const parts = item.id.split('.');
        if (parts.length <= 2) {
          // This is a root item
          acc.push({
            title: item.title,
            url: item.href || '#',
            external: item.external,
            onClick: item.onClick,
            icon: item.icon as LucideIcon,
            badge: item.badge,
            badgeVariant: item.badgeVariant,
            action: item.action,
            isActive: item.isActive || (!item.external && isCurrent(item.href, currentPath)),
            items: menuItems
              .filter(
                (subItem) =>
                  subItem.id.startsWith(prefix) &&
                  subItem.id.split('.').length > 2 &&
                  subItem.id.split('.').slice(0, -1).join('.') === item.id,
              )
              .map((subItem) => ({
                title: subItem.title,
                url: subItem.href || '#',
                onClick: subItem.onClick,
                badge: subItem.badge,
                badgeVariant: subItem.badgeVariant,
              })),
          });
        }
        return acc;
      },
      [] as Array<{
        title: string;
        url: string;
        external?: boolean;
        onClick?: () => void;
        icon?: LucideIcon;
        badge?: string | number;
        badgeVariant?: 'default' | 'action';
        action?: MenuItemAction;
        isActive?: boolean;
        items?: Array<{
          title: string;
          url: string;
          onClick?: () => void;
          badge?: string | number;
          badgeVariant?: 'default' | 'action';
        }>;
      }>,
    );
};

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const menuItems = useMenuItems();
  const menuGroups = useMenuGroups();
  const location = useLocation();
  const { user, teams, activeTeam, setActiveTeam } = useUserStore();
  const { t } = useTranslation();
  // The logo at the top of the sidebar: the app's `sidebar.logo` UI config
  // (which should follow the sidebar theme), else the deployment's
  // `sidebarLogo` from its app identity.
  const logoConfig = useUIConfig<ReactNode>('sidebar.logo', null);
  const logo =
    logoConfig ??
    (appIdentity.sidebarLogo ? (
      <img src={appIdentity.sidebarLogo} alt={appIdentity.name} className="h-5.5 w-auto" />
    ) : null);
  // Content above the user menu at the bottom of the sidebar, such as a
  // notice about the active team, set by the app through the
  // `sidebar.footer` UI config. It should follow the sidebar theme.
  const footer = useUIConfig<ReactNode>('sidebar.footer', null);

  // Build the menu hierarchy for main items
  const defaultItems = buildMenuItems(
    menuItems.filter((item) => !item.groupId),
    location.pathname,
    'main',
  );

  // Items with a `footer.` ID, such as settings, sit above the user. The
  // settings item stays current on every page of the settings area.
  const isOnSettingsPage = isSettingsPath(useSettingsPages(), location.pathname);
  const footerItems = buildMenuItems(
    menuItems.map((item) =>
      item.id === 'footer.settings' && isOnSettingsPage ? { ...item, isActive: true } : item,
    ),
    location.pathname,
    'footer',
  );

  // Group user menu items by their group (second part of the ID)
  const userMenuItems = menuItems
    .filter((item) => item.id.startsWith('user.'))
    .reduce(
      (groups, item) => {
        const parts = item.id.split('.');
        const group = parts.length > 2 ? parts[1] : 'default';
        if (!groups[group]) {
          groups[group] = [];
        }
        groups[group].push(item);
        return groups;
      },
      {} as Record<string, MenuItem[]>,
    );

  // Group team menu items by their group (second part of the ID)
  const teamMenuItems = menuItems
    .filter((item) => item.id.startsWith('team.'))
    .reduce(
      (groups, item) => {
        const parts = item.id.split('.');
        const group = parts.length > 2 ? parts[1] : 'default';
        if (!groups[group]) {
          groups[group] = [];
        }
        groups[group].push(item);
        return groups;
      },
      {} as Record<string, typeof menuItems>,
    );

  // Transform user data for NavUser component
  const userData = user
    ? {
        name: user.email.split('@')[0], // Use part before @ as name
        email: user.email,
        avatar: '',
      }
    : null;

  return (
    <Sidebar collapsible="icon" variant="inset" {...props}>
      <SidebarHeader>
        {logo && (
          <div className="flex h-control items-center px-0.5 group-data-[collapsible=icon]:hidden">
            {logo}
          </div>
        )}
        <TeamSwitcher
          teams={teams}
          activeTeam={activeTeam}
          setActiveTeam={setActiveTeam}
          menuItems={teamMenuItems}
        />
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={defaultItems} />
        {menuGroups.map((group) => (
          <NavMain
            key={group.id}
            label={group.title}
            items={buildMenuItems(
              menuItems.filter((item) => item.groupId === group.id),
              location.pathname,
              group.id,
            )}
          />
        ))}
        {/* Footer items, such as settings, scroll with the menu; with room to
            spare they sit at its bottom, just above the user. */}
        {footerItems.length > 0 && <NavMain items={footerItems} className="mt-auto" />}
      </SidebarContent>
      <SidebarFooter>
        {footer}
        {userData ? (
          <NavUser user={userData} userMenuItems={userMenuItems} />
        ) : (
          <ButtonLink variant="outline" className="w-full" render={<Link to="/login" />}>
            <LogIn />
            {t`Login`}
          </ButtonLink>
        )}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
