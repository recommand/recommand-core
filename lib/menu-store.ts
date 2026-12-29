import { usePermissionChecker } from '@core/hooks/user';
import { meetsRequirement, type RequiredPermission } from '@core/lib/required-permission';
import type { LucideIcon } from 'lucide-react';
import { type ComponentType, useMemo } from 'react';
import { create } from 'zustand';

export interface MenuGroup {
  id: string; // E.g. "main.general" or "main.admin", where "main" indicates the main menu
  title: string;
  // Sort weight among the groups (lower = higher up, default 0). Groups are
  // registered by different packages, so pin the position explicitly.
  order?: number;
}

// Right-hand segment of a root menu item, which then renders as a split
// button, e.g. a shortcut to the currently selected record. Hidden when the
// sidebar is collapsed.
export interface MenuItemAction {
  icon: ComponentType<{ className?: string }>;
  label: string; // Tooltip and accessible name
  href?: string;
  onClick?: () => void;
}

export interface MenuItem {
  id: string; // E.g. "main.parent" or "main.invoice", where "main" indicates the main menu
  title: string;
  // A line under the title, where the item is drawn with one, such as the
  // team switcher's actions.
  description?: string;
  icon?: LucideIcon;
  onClick?: () => void;
  href?: string;
  // `href` leaves the app: it opens in a new tab and the item shows an arrow.
  external?: boolean;
  // Small trailing count/label ("6", "new"). Re-register the item with a new
  // value to update it live; omit (or pass undefined) to clear it.
  badge?: string | number;
  // `action` when what the badge counts needs action: it then takes the
  // warning colour. Neutral otherwise.
  badgeVariant?: 'default' | 'action';
  // Re-register the item to update or clear the action, like `badge`.
  action?: MenuItemAction;
  isActive?: boolean;
  groupId?: string;
  // Only users with this permission see the item. Of several, any one will do.
  // Leave it out only for what every member of a team can open.
  requiredPermission?: RequiredPermission;
  // Sort weight within its menu (lower = higher up, default 0). Items with
  // equal order keep registration order — which across packages is effect
  // timing (reverse-alphabetical by package), so anything that cares about
  // its position should pin itself explicitly.
  order?: number;
}

interface MenuStore {
  items: MenuItem[];
  groups: MenuGroup[];
  registerMenuItem: (item: MenuItem) => void;
  registerMenuGroup: (group: MenuGroup) => void;
}

const useMenuStore = create<MenuStore>((set) => ({
  items: [],
  groups: [],
  registerMenuItem: (item: MenuItem) => {
    set((state) => {
      const existingIndex = state.items.findIndex((existingItem) => existingItem.id === item.id);
      if (existingIndex >= 0) {
        const newItems = [...state.items];
        newItems[existingIndex] = item;
        return { items: newItems };
      }
      return { items: [...state.items, item] };
    });
  },
  registerMenuGroup: (group: MenuGroup) => {
    set((state) => {
      const existingIndex = state.groups.findIndex(
        (existingGroup) => existingGroup.id === group.id,
      );
      if (existingIndex >= 0) {
        const newGroups = [...state.groups];
        newGroups[existingIndex] = group;
        return { groups: newGroups };
      }
      return { groups: [...state.groups, group] };
    });
  },
}));

function useFilteredMenuItems(): MenuItem[] {
  const items = useMenuStore((state) => state.items);
  const hasPermission = usePermissionChecker();

  return useMemo(() => {
    return (
      items
        .filter((item) => meetsRequirement(item.requiredPermission, hasPermission))
        // Stable sort: equal (or absent) order preserves registration order.
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    );
  }, [items, hasPermission]);
}

export const useMenuItems = (): MenuItem[] => {
  return useFilteredMenuItems();
};

export const useGroupedMenuItems = (): Record<string, MenuItem[]> => {
  const items = useFilteredMenuItems();

  return useMemo(() => {
    const groupedItems: Record<string, MenuItem[]> = {};
    items.forEach((item) => {
      const groupId = item.groupId ?? '_default';
      if (!groupedItems[groupId]) {
        groupedItems[groupId] = [];
      }
      groupedItems[groupId].push(item);
    });
    return groupedItems;
  }, [items]);
};

export const useMenuItemActions = (): {
  registerMenuItem: (item: MenuItem) => void;
  registerMenuGroup: (group: MenuGroup) => void;
} => {
  const registerMenuItem = useMenuStore((state) => state.registerMenuItem);
  const registerMenuGroup = useMenuStore((state) => state.registerMenuGroup);
  return useMemo(
    () => ({
      registerMenuItem,
      registerMenuGroup,
    }),
    [registerMenuItem, registerMenuGroup],
  );
};

export const useMenuGroups = (): MenuGroup[] => {
  const groups = useMenuStore((state) => state.groups);
  // Stable sort: equal (or absent) order preserves registration order.
  return useMemo(() => [...groups].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), [groups]);
};

/**
 * The first page in the menu, from top to bottom, among those that need a
 * permission. Pages open to everyone don't count: they say nothing about what
 * the user is here for. Expects the items the user can see.
 */
export function firstPermittedPage(items: MenuItem[], groups: MenuGroup[]): string | null {
  const pages = items.filter((item) => item.requiredPermission && item.href && !item.external);
  const inMain = pages.filter((item) => !item.groupId && item.id.startsWith('main.'));
  const inGroups = groups.flatMap((group) => pages.filter((item) => item.groupId === group.id));

  return [...inMain, ...inGroups, ...pages][0]?.href ?? null;
}

export const useFirstPermittedPage = (): string | null => {
  const items = useMenuItems();
  const groups = useMenuGroups();

  return useMemo(() => firstPermittedPage(items, groups), [items, groups]);
};
