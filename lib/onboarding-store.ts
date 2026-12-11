import { create } from "zustand";
import { useMemo } from "react";
import { useUserStore } from "./user-store";
import { useUIConfig } from "./ui-config-store";
import type { ActiveTeamIsPlayground } from "@core/lib/onboarding-step-filters";
import {
  applicableOnboardingSteps,
  awaitsPlaygroundAnswer,
  isOnboardingStepCompleted,
} from "@core/lib/onboarding-step-filters";

/**
 * Whether the active team is a test team, such as a playground, set by the
 * package that knows as an `ActiveTeamIsPlayground`. Steps marked
 * `skipInPlayground` are then left out, and also while it is `unknown`.
 * Without a package that sets it, no team is a playground.
 */
export const ACTIVE_TEAM_IS_PLAYGROUND_UI_CONFIG = "core.activeTeamIsPlayground";

const useActiveTeamIsPlayground = () =>
  useUIConfig<ActiveTeamIsPlayground>(ACTIVE_TEAM_IS_PLAYGROUND_UI_CONFIG, false);

export interface OnboardingStep {
  id: string;
  scope: "user" | "team";
  title: string;
  description?: string;
  // A few words about the step, shown in the list of steps next to the sign-up form.
  summary?: string;
  showContinueButton?: boolean;
  // Position among the steps (lower comes first, default 0). Steps with equal
  // order keep registration order, which across packages follows effect timing,
  // so a step that has to come before another package's steps pins itself.
  order?: number;
  // How the step appears, once done, in the checklist on the overview that
  // follows sign-up. Without it the step shows there under its own title.
  checklist?: OnboardingChecklistEntry;
  // Left out of the steps for a playground team, where it does not apply, such as billing.
  skipInPlayground?: boolean;
  render: ({ onComplete }: { onComplete: () => Promise<void> }) => React.ReactNode;
}

export interface OnboardingChecklistEntry {
  // The step's name in the checklist, where it reads as something done.
  title?: string;
  // Left out of the checklist, for instance because another step names both.
  hidden?: boolean;
  // Left out of a playground team's checklist, where the step does not apply.
  hiddenInPlayground?: boolean;
  // What the step settled, such as the team's name, under its title.
  Detail?: React.ComponentType<{ teamId: string }>;
}

interface OnboardingStore {
  steps: OnboardingStep[];
  registerOnboardingStep: (step: OnboardingStep) => void;
}

const useOnboardingStore = create<OnboardingStore>((set, get) => ({
  steps: [],
  registerOnboardingStep: (step: OnboardingStep) => {
    set((state) => {
      const existingIndex = state.steps.findIndex(
        (existingItem) => existingItem.id === step.id
      );
      if (existingIndex >= 0) {
        const newSteps = [...state.steps];
        newSteps[existingIndex] = step;
        return { steps: newSteps };
      }
      return { steps: [...state.steps, step] };
    });
  },
}));

export const useOnboardingSteps = (): OnboardingStep[] => {
  const steps = useOnboardingStore((state) => state.steps);
  const isPlayground = useActiveTeamIsPlayground();
  return useMemo(() => applicableOnboardingSteps(steps, isPlayground), [steps, isPlayground]);
};

export const useOnboardingActions = (): {
  registerOnboardingStep: (step: OnboardingStep) => void;
} => {
  const registerOnboardingStep = useOnboardingStore(
    (state) => state.registerOnboardingStep
  );
  return useMemo(
    () => ({
      registerOnboardingStep,
    }),
    [registerOnboardingStep]
  );
};

export const useUncompletedOnboardingSteps = (): OnboardingStep[] => {
  const onboardingSteps = useOnboardingSteps();
  const {completedOnboardingSteps, activeTeam} = useUserStore();

  return useMemo(
    () => onboardingSteps.filter((step) => !isOnboardingStepCompleted(step, completedOnboardingSteps, activeTeam?.id)),
    [onboardingSteps, completedOnboardingSteps, activeTeam]
  );
};

/**
 * Whether the dashboard waits for the active team's playground answer, as a
 * step left out of a playground is still to do and may come first: without
 * waiting, the dashboard would show for a moment before that step.
 */
export const useAwaitsPlaygroundAnswer = (): boolean => {
  const steps = useOnboardingStore((state) => state.steps);
  const isPlayground = useActiveTeamIsPlayground();
  const activeTeamId = useUserStore((state) => state.activeTeam?.id);
  const completedOnboardingSteps = useUserStore((state) => state.completedOnboardingSteps);

  return awaitsPlaygroundAnswer(steps, isPlayground, completedOnboardingSteps, activeTeamId);
};

/**
 * Whether the user is signing up, setting up the account's first team, rather
 * than adding a team later. Going on with a playground during sign-up adds a
 * team too, but until one of the teams has finished its steps the user is
 * still signing up.
 */
export const useIsSigningUp = (): boolean => {
  const onboardingSteps = useOnboardingSteps();
  const teams = useUserStore((state) => state.teams);
  const completedOnboardingSteps = useUserStore((state) => state.completedOnboardingSteps);

  return useMemo(() => {
    if (teams.length <= 1) {
      return true;
    }
    const teamStepIds = onboardingSteps.filter((step) => step.scope === "team").map((step) => step.id);
    const hasSetUpTeam = teams.some((team) =>
      teamStepIds.every((stepId) =>
        completedOnboardingSteps.some((completed) => completed.teamId === team.id && completed.stepId === stepId)
      )
    );
    return !hasSetUpTeam;
  }, [onboardingSteps, teams, completedOnboardingSteps]);
};
