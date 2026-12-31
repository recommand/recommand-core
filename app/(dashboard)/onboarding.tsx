import { toast } from "@core/components/ui/sonner";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import { useActiveTeam } from "@core/hooks/user";
import { useIsSigningUp, usePermittedOnboardingSteps, type OnboardingStep } from "@core/lib/onboarding-store";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { Onboarding } from "@core/api/onboarding";
import { Button } from "@core/components/ui/button";
import { ArrowRight } from "lucide-react";
import { useCallback, useEffect } from "react";
import { NewTeamCancelButton, useNewTeamStepLabel, useNewTeamSteps } from "@core/components/onboarding/new-team";
import { useTranslation } from "@core/hooks/use-translation";

const client = rc<Onboarding>("core");

export default function Onboarding({ step }: { step: OnboardingStep }) {
  const activeTeam = useActiveTeam();
  const addCompletedOnboardingStep = useUserStore(x => x.addCompletedOnboardingStep);
  const { t } = useTranslation();
  // The sign-up panel lists creating the account and confirming the email
  // before the onboarding steps.
  const steps = usePermittedOnboardingSteps();
  const signUpStep = 2 + Math.max(0, steps.findIndex((s) => s.id === step.id));
  const totalSteps = 2 + steps.length;
  // A team added later lists only the steps that set up a team, starting with its name.
  const isSigningUp = useIsSigningUp();
  const newTeamSteps = useNewTeamSteps();
  const newTeamStep = Math.max(0, newTeamSteps.findIndex((s) => s.id === step.id));
  const newTeamStepLabel = useNewTeamStepLabel(step.id);

  // A step can be long, such as the plans; start the next one at its title.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step.id]);

  const onComplete = useCallback(async () => {

    if (step.scope === "team") {
      if (!activeTeam?.id) {
        toast.error(t`You must be in a team to complete this step`);
        return;
      }
    }

    try {
      const response = await client.onboarding.complete.$post({
        json: {
          stepId: step.id,
          teamId: activeTeam?.id ?? null,
        },
      });
      const json = await response.json();
      if (json.success) {
        // Add the step to the completed steps
        addCompletedOnboardingStep(json.completedStep);
      } else {
        toast.error(stringifyActionFailure(json.errors));
      }
    } catch (error) {
      toast.error(t`Failed to complete step`);
    }
  }, [activeTeam?.id, addCompletedOnboardingStep, step.id]);

  return (
    <AuthLayout
      activeStep={isSigningUp ? signUpStep : newTeamStep}
      width="wide"
      steps={isSigningUp ? "sign-up" : "new-team"}
      action={isSigningUp ? undefined : <NewTeamCancelButton />}
    >
      <AuthHeading
        eyebrow={isSigningUp ? t`Step ${String(signUpStep + 1).padStart(2, "0")} of ${String(totalSteps).padStart(2, "0")}` : newTeamStepLabel}
        title={t(step.title)}
        description={step.description ? t(step.description) : undefined}
      />
      <div>{step.render({ onComplete })}</div>
      {step.showContinueButton && (
        <div>
          <Button onClick={onComplete} size="lg">
            {t`Continue`}
            <ArrowRight className="size-4" />
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}
