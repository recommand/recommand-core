import {
  Breadcrumb,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbItem as UIBreadcrumbItem,
} from '@core/components/ui/breadcrumb';
import { SidebarTrigger } from '@core/components/ui/sidebar';
import { StatusPixel } from '@core/components/ui/status-pixel';
import { Tooltip, TooltipContent, TooltipTrigger } from '@core/components/ui/tooltip';
import { useIsMobile } from '@core/hooks/use-mobile';
import { TopBarSearch } from '@core/components/top-bar-search';
import {
  TOPBAR_ACTIONS_UI_CONFIG,
  TOPBAR_ENVIRONMENT_UI_CONFIG,
  type TopbarEnvironmentUIConfig,
} from '@core/lib/topbar-ui-config';
import { useUIConfig } from '@core/lib/ui-config-store';
import { cn } from '@core/lib/utils';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';

export interface BreadcrumbItem {
  label: string;
  href?: string;
  state?: unknown;
}

interface PageProps {
  children: React.ReactNode;
  breadcrumbs?: BreadcrumbItem[];
  className?: string;
  mainClassName?: string;
  style?: React.CSSProperties;
  buttons?: React.ReactNode[];
  controls?: React.ReactNode;
  description?: string;
  title?: React.ReactNode;
  aside?: React.ReactNode;
  asideClassName?: string;
}

/**
 * A page in the work area: a top bar with the breadcrumbs, the app's global
 * actions (`topbar.actions` UI config) and the page's `buttons`, marked as
 * another environment while `topbar.environment` is set; the page
 * title with its description and `controls`; and the content.
 *
 * `buttons` are the page's actions, such as creating, importing or
 * publishing. `controls` act on what the page shows: view switches and
 * filters, or the decisions on the record the page is about. On small
 * screens the top bar has no room for the buttons, so they move to the head.
 *
 * `aside` is a panel to the right of the head and the content, below the top
 * bar, for the detail of what is selected in the page. It stays in place while
 * the content scrolls, and is left out on screens narrower than `lg` and while
 * it renders nothing. For the detail of a row in a list, pass an
 * `EntityPanel`, which moves to a drawer on smaller screens. `asideClassName`
 * sets its width and look; by default it is as wide as a drawer.
 */
export function PageTemplate({
  children,
  breadcrumbs = [],
  className,
  mainClassName,
  style,
  buttons,
  controls,
  description,
  title,
  aside,
  asideClassName,
}: PageProps) {
  const topbarActions = useUIConfig<ReactNode>(TOPBAR_ACTIONS_UI_CONFIG, null);
  const environment = useUIConfig<TopbarEnvironmentUIConfig>(TOPBAR_ENVIRONMENT_UI_CONFIG, null);
  const isMobile = useIsMobile();
  const current = breadcrumbs.at(-1);
  const pageButtons =
    buttons && buttons.length > 0
      ? buttons.map((button, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the buttons are passed as a fixed list.
          <Fragment key={index}>{button}</Fragment>
        ))
      : null;
  const topbarButtons = isMobile ? null : pageButtons;
  const headButtons = isMobile ? pageButtons : null;

  return (
    <div className={cn('flex min-h-full flex-col', className)} style={style}>
      <header
        className={cn(
          'sticky top-0 z-10 flex h-topbar shrink-0 items-center justify-between gap-4 border-b bg-background px-gutter',
          environment &&
            'border-environment-border bg-[repeating-linear-gradient(135deg,var(--environment)_0_8px,var(--environment-stripe)_8px_10px)]',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger className="-ml-2 md:hidden" />
          <Breadcrumb className="min-w-0 overflow-hidden">
            <BreadcrumbList className="flex-nowrap text-foreground">
              {environment && (
                <>
                  <UIBreadcrumbItem className="shrink-0 gap-2">
                    <StatusPixel shape="outline" className="border-2 text-environment-mark" />
                    {environment.description ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              className="cursor-help rounded-sm font-semibold text-environment-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                          }
                        >
                          {environment.label}
                        </TooltipTrigger>
                        <TooltipContent side="bottom" align="start" className="max-w-sm">
                          <p className="text-pretty">{environment.description}</p>
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <span className="font-semibold text-environment-foreground">
                        {environment.label}
                      </span>
                    )}
                  </UIBreadcrumbItem>
                  {breadcrumbs.length > 0 && (
                    <BreadcrumbSeparator className="px-0.5 text-environment-muted">/</BreadcrumbSeparator>
                  )}
                </>
              )}
              {breadcrumbs.map((item, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: breadcrumbs are a fixed path; labels may repeat.
                  <Fragment key={index}>
                    <UIBreadcrumbItem
                      className={cn(
                        // The pages above are capped, so the current page
                        // always keeps room for its name.
                        !isLast && 'hidden max-w-40 shrink-0 md:inline-flex',
                        isLast && 'min-w-12',
                      )}
                    >
                      {item.href && !isLast ? (
                        <BreadcrumbLink
                          render={<Link to={item.href} state={item.state} />}
                          className="truncate underline-offset-4 hover:underline"
                          title={item.label}
                        >
                          {item.label}
                        </BreadcrumbLink>
                      ) : (
                        <BreadcrumbPage className="truncate" title={item.label}>
                          {item.label}
                        </BreadcrumbPage>
                      )}
                    </UIBreadcrumbItem>
                    {!isLast && (
                      <BreadcrumbSeparator className="hidden px-0.5 md:inline-flex">
                        /
                      </BreadcrumbSeparator>
                    )}
                  </Fragment>
                );
              })}
            </BreadcrumbList>
          </Breadcrumb>
        </div>
        <div className="flex shrink-0 items-center gap-3 empty:hidden">
          <TopBarSearch />
          {topbarActions}
          {topbarButtons}
        </div>
      </header>
      <div className="flex flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {current && (
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 px-gutter pt-gutter pb-1">
              <div className="flex min-w-0 flex-col gap-1.5">
                <h1 className="text-page-title">
                  {title !== undefined ? title : current.label || '...'}
                </h1>
                <title>{current.label || '...'}</title>
                {description && (
                  <p className="max-w-2xl text-sm text-balance text-muted-foreground">
                    {description}
                  </p>
                )}
              </div>
              {(controls || headButtons) && (
                <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
                  {controls}
                  {headButtons}
                </div>
              )}
            </div>
          )}
          <main className={cn('flex-1 space-y-4 px-gutter pt-4 pb-gutter', mainClassName)}>
            {children}
          </main>
        </div>
        {aside && (
          <aside
            className={cn(
              'sticky top-topbar hidden h-[calc(100svh-var(--spacing-topbar)-1rem)] w-drawer shrink-0 self-start overflow-y-auto border-l bg-background lg:not-empty:block',
              asideClassName,
            )}
          >
            {aside}
          </aside>
        )}
      </div>
    </div>
  );
}
