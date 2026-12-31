import { create } from "zustand";
import { useMemo } from "react";
import { usePermissionChecker } from "@core/hooks/user";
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
  // All the permissions a team step needs. A member without one of them is not
  // asked to do the step: it is left to those who can.
  requiredPermissions?: string[];
  // How the step appears, once done, in the checklist on the overview that
  // follows sign-up. Without it the step shows there under its own title.
  checklist?: OnboardingChecklistEntry;
  render: ({ onComplete }: { onComplete: () => Promise<void> }) => React.ReactNode;
}

export interface OnboardingChecklistEntry {
  // The step's name in the checklist, where it reads as something done.
  title?: string;
  // Left out of the checklist, for instance because another step names both.
  hidden?: boolean;
  // What the step settled, such as the team's name, under its title.
  Detail?: React.ComponentType<{ teamId: string }>;
}

/**
 * Whether a step applies to the active team. A package that knows a step does
 * not apply to some teams sets a filter, and the step is left out of the steps
 * and of anything listing them while the filter returns false for it.
 */
export type OnboardingStepFilter = (step: OnboardingStep) => boolean;

interface OnboardingStore {
  steps: OnboardingStep[];
  filters: Record<string, OnboardingStepFilter>;
  registerOnboardingStep: (step: OnboardingStep) => void;
  setOnboardingStepFilter: (id: string, filter: OnboardingStepFilter | null) => void;
}

const useOnboardingStore = create<OnboardingStore>((set) => ({
  steps: [],
  filters: {},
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
  setOnboardingStepFilter: (id, filter) => {
    set((state) => {
      const filters = { ...state.filters };
      if (filter) {
        filters[id] = filter;
      } else {
        delete filters[id];
      }
      return { filters };
    });
  },
}));

export const useOnboardingSteps = (): OnboardingStep[] => {
  const steps = useOnboardingStore((state) => state.steps);
  const filters = useOnboardingStore((state) => state.filters);
  // Stable sort: equal (or absent) order preserves registration order.
  return useMemo(() => {
    const applies = Object.values(filters);
    return steps
      .filter((step) => applies.every((filter) => filter(step)))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }, [steps, filters]);
};

export const useOnboardingActions = (): {
  registerOnboardingStep: (step: OnboardingStep) => void;
  setOnboardingStepFilter: (id: string, filter: OnboardingStepFilter | null) => void;
} => {
  const registerOnboardingStep = useOnboardingStore(
    (state) => state.registerOnboardingStep
  );
  const setOnboardingStepFilter = useOnboardingStore(
    (state) => state.setOnboardingStepFilter
  );
  return useMemo(
    () => ({
      registerOnboardingStep,
      setOnboardingStepFilter,
    }),
    [registerOnboardingStep, setOnboardingStepFilter]
  );
};

/** Whether a user who holds the permissions `hasPermission` answers for can do a step. */
export const isStepPermitted = (
  step: Pick<OnboardingStep, "requiredPermissions" | "scope">,
  hasPermission: (permissionId: string) => boolean
): boolean => step.scope !== "team" || (step.requiredPermissions ?? []).every(hasPermission);

/** The onboarding steps the user has the permissions for in the active team. */
export const usePermittedOnboardingSteps = (): OnboardingStep[] => {
  const steps = useOnboardingSteps();
  const activeTeam = useUserStore((state) => state.activeTeam);
  const hasPermission = usePermissionChecker();

  return useMemo(
    () =>
      // Without a team there are no permissions to tell by yet
      activeTeam ? steps.filter((step) => isStepPermitted(step, hasPermission)) : steps,
    [steps, activeTeam, hasPermission]
  );
};

export const useUncompletedOnboardingSteps = (): OnboardingStep[] => {
  const onboardingSteps = usePermittedOnboardingSteps();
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
 * than adding a team later. A package can add a team for the user during
 * sign-up too, but until one of the teams has finished its steps the user is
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
