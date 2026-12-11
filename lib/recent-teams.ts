import type { Team } from "@core/data/teams";
import { useUserStore } from "@core/lib/user-store";

const RECENT_TEAMS_STORAGE_KEY = "recommand-recent-team-ids";
const RECENT_TEAMS_LIMIT = 10;

function readRecentTeamIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_TEAMS_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function rememberTeam(teamId: string | undefined): void {
  if (!teamId) return;
  try {
    const ids = [teamId, ...readRecentTeamIds().filter((id) => id !== teamId)].slice(0, RECENT_TEAMS_LIMIT);
    localStorage.setItem(RECENT_TEAMS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Without storage, leaving a team falls back to the first other team.
  }
}

let isTracking = false;

/**
 * Starts remembering the teams the user works in, most recent first, so that
 * leaving or deleting a team can go back to the one used before it. Safe to
 * call more than once.
 */
export function trackRecentTeams(): void {
  if (isTracking) return;
  isTracking = true;
  rememberTeam(useUserStore.getState().activeTeam?.id);
  useUserStore.subscribe((state, previous) => {
    if (state.activeTeam?.id !== previous.activeTeam?.id) rememberTeam(state.activeTeam?.id);
  });
}

/**
 * The team to switch to once `teamId` is left or deleted: the one used most
 * recently before it, or else the first other team. Null when there is none.
 */
export function teamToReturnTo(teamId: string): Team | null {
  const others = useUserStore.getState().teams.filter((team) => team.id !== teamId);
  for (const id of readRecentTeamIds()) {
    const team = others.find((other) => other.id === id);
    if (team) return team;
  }
  return others[0] ?? null;
}

/**
 * Takes a team the user left or deleted out of their teams, and switches to
 * the team they used before it.
 */
export function leaveTeam(teamId: string): void {
  const { activeTeam, setActiveTeam, removeTeam } = useUserStore.getState();
  if (activeTeam?.id === teamId) {
    const next = teamToReturnTo(teamId);
    // Switched first, so the team is never the first one in the list by accident
    if (next) setActiveTeam(next);
  }
  removeTeam(teamId);
}
