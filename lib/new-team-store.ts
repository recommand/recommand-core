import { useMemo } from "react";
import { create } from "zustand";
import type { Team } from "@core/data/teams";
import { useOnboardingSteps } from "@core/lib/onboarding-store";
import { useUserStore } from "@core/lib/user-store";

const RETURN_TEAM_STORAGE_KEY = "recommand-new-team-return-id";

function readReturnTeamId(): string | null {
  try {
    return sessionStorage.getItem(RETURN_TEAM_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeReturnTeamId(teamId: string | null): void {
  try {
    if (teamId) {
      sessionStorage.setItem(RETURN_TEAM_STORAGE_KEY, teamId);
    } else {
      sessionStorage.removeItem(RETURN_TEAM_STORAGE_KEY);
    }
  } catch {
    // Without storage, cancelling falls back to another team that is set up.
  }
}

interface NewTeamState {
  /** The new team's name is being asked for; the team does not exist yet. */
  isNaming: boolean;
  /** The team the user came from, where cancelling takes them back to. */
  returnTeamId: string | null;
  startNewTeam: (returnTeamId: string | null) => void;
  stopNaming: () => void;
}

const useNewTeamStore = create<NewTeamState>((set) => ({
  isNaming: false,
  returnTeamId: readReturnTeamId(),
  startNewTeam: (returnTeamId) => {
    writeReturnTeamId(returnTeamId);
    set({ isNaming: true, returnTeamId });
  },
  stopNaming: () => set({ isNaming: false }),
}));

/** Whether the new team's name is being asked for, before the team is created. */
export const useIsNamingNewTeam = (): boolean => useNewTeamStore((state) => state.isNaming);

/**
 * Starts adding a team: the name first, on a page of its own, then the steps
 * that set up a team. `returnTeamId` is the team to go back to on cancel.
 */
export const useStartNewTeam = (): ((returnTeamId: string | null) => void) =>
  useNewTeamStore((state) => state.startNewTeam);

export const useStopNamingNewTeam = (): (() => void) => useNewTeamStore((state) => state.stopNaming);

/**
 * The team that cancelling the new team's setup returns to: the one the user
 * came from, or else another of their teams that is set up. Null when there is
 * no other team to go to.
 */
export const useNewTeamReturnTeam = (): Team | null => {
  const returnTeamId = useNewTeamStore((state) => state.returnTeamId);
  const isNaming = useNewTeamStore((state) => state.isNaming);
  const teams = useUserStore((state) => state.teams);
  const activeTeam = useUserStore((state) => state.activeTeam);
  const completedOnboardingSteps = useUserStore((state) => state.completedOnboardingSteps);
  const onboardingSteps = useOnboardingSteps();

  return useMemo(() => {
    // While naming, the active team is still the one the user came from.
    const others = (teams as (Team & { isMember?: boolean })[]).filter(
      (team) => team.isMember !== false && (isNaming || team.id !== activeTeam?.id)
    );
    const remembered = others.find((team) => team.id === returnTeamId);
    if (remembered) {
      return remembered;
    }
    const teamStepIds = onboardingSteps.filter((step) => step.scope === "team").map((step) => step.id);
    const isSetUp = (team: Team) =>
      teamStepIds.every((stepId) =>
        completedOnboardingSteps.some((completed) => completed.teamId === team.id && completed.stepId === stepId)
      );
    return others.find(isSetUp) ?? null;
  }, [returnTeamId, isNaming, teams, activeTeam?.id, completedOnboardingSteps, onboardingSteps]);
};
