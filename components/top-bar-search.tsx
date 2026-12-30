import { Button } from '@core/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@core/components/ui/dialog';
import { Kbd } from '@core/components/ui/kbd';
import { Spinner } from '@core/components/ui/spinner';
import { useIsMobile } from '@core/hooks/use-mobile';
import { useTranslation } from '@core/hooks/use-translation';
import { useActiveTeam, useUser } from '@core/hooks/user';
import { readSearchHistory, rememberSearchResult, writeSearchHistory } from '@core/lib/search-history';
import {
  SEARCH_UI_CONFIG,
  type SearchActionGroup,
  type SearchGroup,
  type SearchResult,
  type SearchUIConfig,
} from '@core/lib/search-ui-config';
import { useUIConfig } from '@core/lib/ui-config-store';
import { cn } from '@core/lib/utils';
import { Command as CommandPrimitive } from 'cmdk';
import { ArrowRight, SearchIcon } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

/** How long typing pauses before the search runs. */
const SEARCH_DELAY_MS = 200;

const isApplePlatform = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * The search field in the top bar and the dialog it opens, also with ⌘K or
 * Ctrl K anywhere on the page. Shown when the app sets the `topbar.search` UI
 * config (see `SearchUIConfig`).
 */
export function TopBarSearch() {
  const config = useUIConfig<SearchUIConfig>(SEARCH_UI_CONFIG, null);
  const activeTeam = useActiveTeam();
  const isMobile = useIsMobile();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const enabled = config !== null && activeTeam !== null;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  if (!enabled) return null;

  const shortcut = isApplePlatform() ? '⌘K' : 'Ctrl K';

  return (
    <>
      {isMobile ? (
        <Button variant="ghost" size="icon" aria-label={config.placeholder} onClick={() => setOpen(true)}>
          <SearchIcon />
        </Button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-keyshortcuts="Meta+K Control+K"
          className="flex h-9 w-64 items-center justify-between gap-2 rounded-md bg-muted px-3 text-sm text-placeholder outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{config.placeholder}</span>
          <Kbd className="bg-background">{shortcut}</Kbd>
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          className="top-[12vh] max-w-[calc(100%-2rem)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-[680px]"
        >
          <DialogTitle className="sr-only">{t`Search`}</DialogTitle>
          <DialogDescription className="sr-only">{config.hint}</DialogDescription>
          {open && <SearchPanel config={config} teamId={activeTeam.id} onClose={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

type SearchState =
  | { status: 'idle' }
  | { status: 'loading'; groups: SearchGroup[] | null; actionGroups: SearchActionGroup[] }
  | { status: 'done'; groups: SearchGroup[]; actionGroups: SearchActionGroup[] }
  | { status: 'error' };

function SearchPanel({
  config,
  teamId,
  onClose,
}: {
  config: NonNullable<SearchUIConfig>;
  teamId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const userId = useUser()?.id ?? 'anonymous';
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<string | null>(null);
  const [state, setState] = useState<SearchState>({ status: 'idle' });
  const [recent, setRecent] = useState<SearchResult[]>(() => readSearchHistory(userId, teamId));
  const trimmed = query.trim();

  // The history as stored shows at once; what no longer exists drops out once
  // the app has checked it.
  const { refreshRecent } = config;
  useEffect(() => {
    const stored = readSearchHistory(userId, teamId);
    if (!refreshRecent || stored.length === 0) return;
    const controller = new AbortController();
    refreshRecent(stored, { teamId, signal: controller.signal })
      .then((current) => {
        if (controller.signal.aborted) return;
        writeSearchHistory(userId, teamId, current);
        setRecent(current);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [refreshRecent, userId, teamId]);

  const { search, actions } = config;
  useEffect(() => {
    if (!trimmed) {
      setState({ status: 'idle' });
      return;
    }
    const controller = new AbortController();
    setState((previous) => ({
      status: 'loading',
      groups: previous.status === 'done' ? previous.groups : null,
      actionGroups: previous.status === 'done' ? previous.actionGroups : [],
    }));
    const timeout = window.setTimeout(() => {
      search(trimmed, { teamId, scope, signal: controller.signal })
        .then((groups) => {
          if (controller.signal.aborted) return;
          setState({ status: 'done', groups, actionGroups: scope === null ? (actions?.(trimmed, groups) ?? []) : [] });
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          console.error('Search failed:', error);
          setState({ status: 'error' });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [search, actions, trimmed, scope, teamId]);

  const groups = useMemo(() => {
    const found = state.status === 'done' || state.status === 'loading' ? (state.groups ?? []) : [];
    return found.filter((group) => group.results.length > 0 && (scope === null || group.scope === scope));
  }, [state, scope]);
  // The actions belong to the search they came with, so they are never those of
  // a newer query that is still being searched.
  const actionGroups = useMemo(() => {
    const found = state.status === 'done' || state.status === 'loading' ? state.actionGroups : [];
    return scope === null ? found.filter((group) => group.actions.length > 0) : [];
  }, [state, scope]);
  const recentInScope = useMemo(
    () => recent.filter((result) => scope === null || result.scope === scope),
    [recent, scope],
  );

  const open = useCallback(
    (href: string, result?: SearchResult) => {
      if (result) setRecent(rememberSearchResult(userId, teamId, result));
      onClose();
      navigate(href);
    },
    [navigate, onClose, teamId, userId],
  );

  const scopes = [{ id: null, label: t`All` }, ...config.scopes];
  const cycleScope = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const index = scopes.findIndex((entry) => entry.id === scope);
    const next = (index + (event.shiftKey ? scopes.length - 1 : 1)) % scopes.length;
    setScope(scopes[next].id);
  };

  const showsResults = trimmed !== '';
  const isSearching = state.status === 'loading';

  // The highlighted row. When the rows change, as with a new search or scope,
  // the first one is highlighted, so Enter always opens a row that is shown.
  const rowValues = useMemo(
    () =>
      showsResults
        ? [
            ...groups.flatMap((group) => [
              ...group.results.map((result) => result.key),
              ...(group.more ? [`more:${group.scope}`] : []),
            ]),
            ...actionGroups.flatMap((group) => group.actions.map((action) => `action:${action.key}`)),
          ]
        : recentInScope.map((result) => result.key),
    [showsResults, groups, actionGroups, recentInScope],
  );
  const [highlighted, setHighlighted] = useState('');
  useEffect(() => {
    setHighlighted((current) => (rowValues.includes(current) ? current : (rowValues[0] ?? '')));
  }, [rowValues]);

  return (
    <CommandPrimitive
      shouldFilter={false}
      loop
      value={highlighted}
      onValueChange={setHighlighted}
      onKeyDown={cycleScope}
      className="flex min-w-0 flex-col"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-3.5">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <CommandPrimitive.Input
          // The dialog only moves focus when it mounts, not when it is opened again while it closes.
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={config.placeholder}
          className="min-w-0 flex-1 bg-transparent font-mono text-sm outline-none placeholder:font-sans placeholder:text-placeholder"
        />
        {isSearching && <Spinner className="size-4 text-muted-foreground" />}
        <div
          className="order-last flex w-full shrink-0 items-center gap-1.5 sm:order-none sm:w-auto"
          role="radiogroup"
          aria-label={t`Search in`}
        >
          {scopes.map((entry) => (
            <button
              key={entry.id ?? 'all'}
              type="button"
              role="radio"
              aria-checked={scope === entry.id}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setScope(entry.id)}
              className={cn(
                'rounded-sm border px-2 py-0.5 text-xs transition-colors',
                scope === entry.id
                  ? 'border-transparent bg-active text-primary'
                  : 'border-dashed border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {entry.label}
            </button>
          ))}
          <span className="hidden pl-1.5 text-micro text-muted-foreground sm:inline">Esc</span>
        </div>
      </div>

      <CommandPrimitive.List className="max-h-[min(60vh,440px)] overflow-y-auto overscroll-contain py-1 scroll-py-8">
        {showsResults ? (
          <>
            {groups.map((group) => (
              <ResultGroup key={group.scope} heading={group.heading}>
                {group.results.map((result) => (
                  <ResultItem key={result.key} value={result.key} onSelect={() => open(result.href, result)}>
                    {config.renderResult(result)}
                  </ResultItem>
                ))}
                {group.more && (
                  <ResultItem value={`more:${group.scope}`} onSelect={() => open(group.more!.href)}>
                    <span className="flex min-w-0 items-center gap-3">
                      <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{group.more.label}</span>
                    </span>
                  </ResultItem>
                )}
              </ResultGroup>
            ))}
            {actionGroups.map((group) => (
              <ResultGroup key={`actions:${group.id}`} heading={group.heading}>
                {group.actions.map((action) => (
                  <ResultItem key={action.key} value={`action:${action.key}`} onSelect={() => open(action.href)}>
                    <span className="flex min-w-0 items-center gap-3">
                      <action.icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{action.label}</span>
                    </span>
                  </ResultItem>
                ))}
              </ResultGroup>
            ))}
            {groups.length === 0 && actionGroups.length === 0 && (
              <p className="px-5 py-8 text-center text-sm text-muted-foreground">
                {state.status === 'error'
                  ? t`Search is not available right now. Try again in a moment.`
                  : state.status === 'done'
                    ? t`Nothing found for “${trimmed}”.`
                    : t`Searching…`}
              </p>
            )}
          </>
        ) : recentInScope.length > 0 ? (
          <ResultGroup heading={t`Recent`}>
            {recentInScope.map((result) => {
              const ScopeIcon = config.scopes.find((s) => s.id === result.scope)?.icon;
              return (
                <ResultItem key={result.key} value={result.key} onSelect={() => open(result.href, result)}>
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    {ScopeIcon && <ScopeIcon className="size-4" />}
                  </span>
                  <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                    {config.renderResult(result)}
                  </span>
                </ResultItem>
              );
            })}
          </ResultGroup>
        ) : (
          <div className="px-5 py-8 text-center">
            <p className="text-sm text-foreground">{t`Find anything by typing part of it.`}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t`What you open from here is listed here next time.`}</p>
          </div>
        )}
      </CommandPrimitive.List>

      <div className="flex items-center justify-between gap-4 border-t bg-muted/50 px-5 py-2.5 text-table-head text-muted-foreground [text-transform:var(--table-head-transform)]">
        <div className="hidden gap-4 sm:flex">
          <span>{t`↑↓ Move`}</span>
          <span>{t`↵ Open`}</span>
          <span>{t`Tab Filter`}</span>
        </div>
        <span className="truncate">{config.hint}</span>
      </div>
    </CommandPrimitive>
  );
}

function ResultGroup({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <CommandPrimitive.Group
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-5 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-table-head [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:[text-transform:var(--table-head-transform)]"
    >
      {children}
    </CommandPrimitive.Group>
  );
}

function ResultItem({
  value,
  onSelect,
  children,
}: {
  value: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <CommandPrimitive.Item
      value={value}
      onSelect={onSelect}
      className="flex min-h-9 cursor-pointer items-center justify-between gap-3 px-5 py-2 text-sm outline-none select-none data-[selected=true]:bg-active"
    >
      {children}
    </CommandPrimitive.Item>
  );
}
