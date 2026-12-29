import { Tabs, TabsList, TabsTrigger } from '@core/components/ui/tabs';
import { useMenuItems } from '@core/lib/menu-store';
import { useLocation, useNavigate } from 'react-router';

/**
 * Menu items with a `settings.` ID are the pages of the settings area, such
 * as the team and billing. Each settings page shows them as tabs, and the
 * sidebar's settings item is current on any of them.
 */
export const SETTINGS_MENU_PREFIX = 'settings.';

const isUnder = (href: string, path: string) => path === href || path.startsWith(`${href}/`);

/** The settings pages, in menu order. */
export function useSettingsPages() {
  return useMenuItems().filter(
    (item): item is typeof item & { href: string } =>
      item.id.startsWith(SETTINGS_MENU_PREFIX) && Boolean(item.href),
  );
}

/** Whether a path is one of the settings pages or below one. */
export function isSettingsPath(pages: { href: string }[], path: string) {
  return pages.some((page) => isUnder(page.href, path));
}

/**
 * The tabs of the settings area, below the page head. Left out while there is
 * only one settings page.
 */
export function SettingsTabs() {
  const pages = useSettingsPages();
  const location = useLocation();
  const navigate = useNavigate();
  if (pages.length < 2) return null;
  // A page can sit below another, as the roles do below the team: the closest one is current
  const current =
    pages
      .filter((page) => isUnder(page.href, location.pathname))
      .toSorted((left, right) => right.href.length - left.href.length)[0]?.id ?? pages[0].id;

  return (
    <Tabs
      value={current}
      onValueChange={(value) => {
        const page = pages.find((entry) => entry.id === value);
        if (page) navigate(page.href);
      }}
    >
      <TabsList
        variant="line"
        className="-mx-gutter w-auto justify-start overflow-x-auto px-gutter"
      >
        {pages.map((page) => (
          <TabsTrigger key={page.id} value={page.id} className="font-normal">
            {page.title}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
