import { EditTeamDialog } from '@core/components/team-dialogs';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@core/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@core/components/ui/popover';
import { Skeleton } from '@core/components/ui/skeleton';
import type { Team } from '@core/data/teams';
import { useTranslation } from '@core/hooks/use-translation';
import type { MenuItem } from '@core/lib/menu-store';
import { useStartNewTeam } from '@core/lib/new-team-store';
import { useUIConfig } from '@core/lib/ui-config-store';
import { cn } from '@core/lib/utils';
import { Check, ChevronDown, Pencil, Plus, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';

type TeamMeta = (team: Team, place: 'sidebar' | 'panel') => ReactNode;

// Admins also see teams they are not a member of.
type ListedTeam = Team & { isMember?: boolean };

/** The team's logo, or its initials, on a small tile. */
function TeamTile({ team, className }: { team: Team; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-background text-micro font-medium text-foreground',
        className,
      )}
    >
      {team.logoUrl ? (
        // biome-ignore lint/performance/noImgElement: a plain Vite app; there is no image component to use.
        <img src={team.logoUrl} alt="" className="size-full object-contain p-0.5" />
      ) : (
        team.name
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => word[0])
          .join('')
          .toUpperCase()
      )}
    </span>
  );
}

/** A section heading in the panel, in the table-head style. */
function PanelLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 pt-1.5 pb-1 text-table-head text-muted-foreground [text-transform:var(--table-head-transform)]">
      {children}
    </div>
  );
}

export function TeamSwitcher({
  teams,
  activeTeam,
  setActiveTeam,
  menuItems,
}: {
  teams: Team[];
  activeTeam: Team | null;
  setActiveTeam: (team: Team) => void;
  menuItems: Record<string, MenuItem[]>;
}) {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isEditTeamDialogOpen, setIsEditTeamDialogOpen] = useState(false);
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const { t } = useTranslation();
  const startNewTeam = useStartNewTeam();
  // A line under each team's name, such as its environment, set by the app
  // through the `team-switcher.meta` UI config. `place` says whether it is
  // drawn in the sidebar or in the panel.
  const teamMeta = useUIConfig<TeamMeta | null>('team-switcher.meta', null);
  // A dialog opened from the panel opens once the panel has closed, so the
  // panel handing the focus back to its trigger cannot take it from the dialog.
  const afterCloseRef = useRef<(() => void) | null>(null);
  const closeThen = (action: () => void) => {
    afterCloseRef.current = action;
    setIsDropdownOpen(false);
  };

  const handleEditTeam = (team: Team) => {
    closeThen(() => {
      setEditingTeam(team);
      setIsEditTeamDialogOpen(true);
    });
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
  };

  const matches = (team: Team) =>
    !searchQuery.trim() || team.name.toLowerCase().includes(searchQuery.toLowerCase());
  const myTeams = teams.filter(
    (team: ListedTeam) => (team.isMember === true || team.isMember === undefined) && matches(team),
  );
  const otherTeams = teams.filter((team: ListedTeam) => team.isMember === false && matches(team));

  const chooseTeam = (team: Team) => {
    setActiveTeam(team);
    setIsDropdownOpen(false);
    setSearchQuery('');
  };

  if (!activeTeam) {
    return (
      <div className="flex h-14 flex-col justify-center gap-1.5 rounded-lg border border-sidebar-border-strong px-3 group-data-[collapsible=icon]:hidden">
        <Skeleton className="h-3.5 w-28 bg-sidebar-accent" />
        <Skeleton className="h-3 w-16 bg-sidebar-accent" />
      </div>
    );
  }

  const rowClassName =
    'group/team flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent data-current:bg-active';

  return (
    <>
      <Popover
        open={isDropdownOpen}
        onOpenChange={(open) => {
          setIsDropdownOpen(open);
          if (open) afterCloseRef.current = null;
          else setSearchQuery('');
        }}
        onOpenChangeComplete={(open) => {
          if (open) return;
          const action = afterCloseRef.current;
          afterCloseRef.current = null;
          action?.();
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg border border-sidebar-border-strong px-3 py-2 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-popup-open:bg-sidebar-accent group-data-[collapsible=icon]:size-control group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0"
            />
          }
        >
          <TeamTile
            team={activeTeam}
            className="hidden size-7 group-data-[collapsible=icon]:flex"
          />
          <div className="grid min-w-0 flex-1 gap-0.5 group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm text-sidebar-accent-foreground">
              {activeTeam.name}
            </span>
            {/* Wraps rather than cut off: in some languages the line is longer than the sidebar is wide. */}
            {teamMeta && <span className="min-w-0 break-words">{teamMeta(activeTeam, 'sidebar')}</span>}
          </div>
          <ChevronDown className="size-4 shrink-0 text-sidebar-muted-foreground group-data-[collapsible=icon]:hidden" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={6}
          className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-1 p-1"
        >
          {teams.length > 5 && (
            <InputGroup className="h-control-sm">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                placeholder={t`Search teams...`}
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                autoFocus
              />
            </InputGroup>
          )}

          {myTeams.length > 0 && (
            <div className="flex flex-col">
              <PanelLabel>{t`My teams`}</PanelLabel>
              <div className="flex max-h-75 flex-col gap-0.5 overflow-y-auto">
                {myTeams.map((team) => (
                  <div key={team.id} className="relative">
                    <button
                      type="button"
                      data-current={team.id === activeTeam.id ? '' : undefined}
                      className={rowClassName}
                      onClick={() => chooseTeam(team)}
                    >
                      <TeamTile team={team} />
                      <div className="grid min-w-0 flex-1">
                        <span className="truncate">{team.name}</span>
                        {teamMeta && <span className="min-w-0 break-words">{teamMeta(team, 'panel')}</span>}
                      </div>
                      {team.id === activeTeam.id && (
                        <Check className="mr-8 size-4 text-foreground" />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t`Edit team`}
                      title={t`Edit team`}
                      onClick={() => handleEditTeam(team)}
                      className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 [div:hover>&]:opacity-100"
                    >
                      <Pencil className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {otherTeams.length > 0 && (
            <div className="flex flex-col border-t pt-1">
              <PanelLabel>{t`Other teams`}</PanelLabel>
              <div className="flex max-h-50 flex-col gap-0.5 overflow-y-auto">
                {otherTeams.map((team) => (
                  <button
                    key={team.id}
                    type="button"
                    className={rowClassName}
                    onClick={() => chooseTeam(team)}
                  >
                    <TeamTile team={team} />
                    <span className="truncate">{team.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchQuery.trim() && myTeams.length === 0 && otherTeams.length === 0 && (
            <div className="py-6 text-center text-sm text-muted-foreground">{t`No teams found`}</div>
          )}

          {!searchQuery.trim() && (
            <div className="flex flex-col gap-0.5 border-t pt-1">
              <button
                type="button"
                className={rowClassName}
                onClick={() => {
                  // The new team is set up on a page of its own, which opens
                  // once the panel has closed.
                  closeThen(() => startNewTeam(activeTeam.id));
                }}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed">
                  <Plus className="size-4" />
                </span>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate">{t`Create team`}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t`Separate billing, companies and keys`}
                  </span>
                </span>
              </button>
              {menuItems &&
                Object.values(menuItems)
                  .flat()
                  .map((item) => {
                    const content = (
                      <>
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border">
                          {item.icon && <item.icon className="size-4" />}
                        </span>
                        <span className="grid min-w-0 flex-1">
                          <span className="truncate">{item.title}</span>
                          {item.description && (
                            <span className="truncate text-xs text-muted-foreground">{item.description}</span>
                          )}
                        </span>
                      </>
                    );
                    return item.href && !item.onClick ? (
                      <Link
                        key={item.id}
                        to={item.href}
                        className={rowClassName}
                        onClick={() => setIsDropdownOpen(false)}
                      >
                        {content}
                      </Link>
                    ) : (
                      <button
                        key={item.id}
                        type="button"
                        className={rowClassName}
                        onClick={() => closeThen(() => item.onClick?.())}
                      >
                        {content}
                      </button>
                    );
                  })}
            </div>
          )}
        </PopoverContent>
      </Popover>

      <EditTeamDialog
        team={editingTeam}
        open={isEditTeamDialogOpen}
        onOpenChange={setIsEditTeamDialogOpen}
      />
    </>
  );
}
