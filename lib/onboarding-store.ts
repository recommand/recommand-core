import { create } from "zustand";
import { useMemo } from "react";
import { useUserStore } from "./user-store";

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
  // The step shows the button that deletes the team being set up itself, from
  // `deleteTeamButton`, instead of below its content.
  placesDeleteTeamButton?: boolean;
  render: ({
    onComplete,
    deleteTeamButton,
  }: {
    onComplete: () => Promise<void>;
    /**
     * The button that deletes the team being set up, or null where it is not
     * offered. Only for a step that sets `placesDeleteTeamButton`.
     */
    deleteTeamButton: React.ReactNode;
  }) => React.ReactNode;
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
  // Stable sort: equal (or absent) order preserves registration order.
  return useMemo(
    () => [...steps].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [steps]
  );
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

  return useMemo(() => {
    return onboardingSteps.filter(
      (step) =>
        !completedOnboardingSteps.some((completedStep) => {
          if (step.id !== completedStep.stepId) {
            return false;
          }

          if (step.scope === "team") {
            // For team steps, we need to check if the teamId is not null and if it matches the active team
            return completedStep.teamId !== null && completedStep.teamId === activeTeam?.id;
          }

          return true;
        })
    );
  }, [onboardingSteps, completedOnboardingSteps, activeTeam]);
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
