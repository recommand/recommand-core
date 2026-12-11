import type { CompletedOnboardingStep } from "@core/data/onboarding";

/**
 * Whether the active team is a test team, such as a playground, or `unknown`
 * while the package that knows has not answered yet.
 */
export type ActiveTeamIsPlayground = boolean | "unknown";

interface FilteredStep {
  id: string;
  order?: number;
  scope: "user" | "team";
  skipInPlayground?: boolean;
}

/**
 * The steps that apply to the active team, in order. A step left out of a
 * playground is also left out until the team is known not to be one, so a
 * playground never shows it, not even while its answer is on its way. Steps
 * with equal (or no) order keep the order they were registered in.
 */
export const applicableOnboardingSteps = <Step extends FilteredStep>(
  steps: readonly Step[],
  isPlayground: ActiveTeamIsPlayground,
) =>
  steps
    .filter((step) => !step.skipInPlayground || isPlayground === false)
    .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0));

/** Whether the user completed a step, a team step for the active team. */
export const isOnboardingStepCompleted = (
  step: FilteredStep,
  completedSteps: readonly Pick<CompletedOnboardingStep, "stepId" | "teamId">[],
  activeTeamId: string | undefined,
) =>
  completedSteps.some(
    (completed) =>
      completed.stepId === step.id &&
      (step.scope !== "team" || (completed.teamId !== null && completed.teamId === activeTeamId)),
  );

/**
 * Whether the active team's steps can only be told once it is known whether
 * the team is a playground: a step left out of a playground is still to do,
 * and may come first once the answer is there.
 */
export const awaitsPlaygroundAnswer = (
  steps: readonly FilteredStep[],
  isPlayground: ActiveTeamIsPlayground,
  completedSteps: readonly Pick<CompletedOnboardingStep, "stepId" | "teamId">[],
  activeTeamId: string | undefined,
) =>
  isPlayground === "unknown" &&
  steps.some((step) => step.skipInPlayground && !isOnboardingStepCompleted(step, completedSteps, activeTeamId));
