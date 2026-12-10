import { toast } from "@core/components/ui/sonner";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import { useActiveTeam, useHasPermission } from "@core/hooks/user";
import { useIsSigningUp, useOnboardingSteps, type OnboardingStep } from "@core/lib/onboarding-store";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { Onboarding } from "@core/api/onboarding";
import type { Auth } from "@core/api/auth";
import { Button } from "@core/components/ui/button";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { ArrowRight, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "@core/hooks/use-translation";

const client = rc<Onboarding>("core");
const authClient = rc<Auth>("core");

export default function Onboarding({ step }: { step: OnboardingStep }) {
  const activeTeam = useActiveTeam();
  const addCompletedOnboardingStep = useUserStore(x => x.addCompletedOnboardingStep);
  const { t } = useTranslation();
  // The sign-up panel lists creating the account and confirming the email
  // before the onboarding steps.
  const steps = useOnboardingSteps();
  const activeStep = 2 + Math.max(0, steps.findIndex((s) => s.id === step.id));
  const totalSteps = 2 + steps.length;
  // A team added later is set up on a plain page, without the sign-up panel and its steps.
  const isSigningUp = useIsSigningUp();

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

  // Signing up sets up the account's only team, so deleting it is not offered there.
  const deleteTeamButton = step.scope === "team" && !isSigningUp ? <DeleteOnboardingTeamButton /> : null;

  return (
    <AuthLayout activeStep={activeStep} wide showAside={isSigningUp}>
      <AuthHeading
        eyebrow={isSigningUp ? t`Step ${String(activeStep + 1).padStart(2, "0")} of ${String(totalSteps).padStart(2, "0")}` : undefined}
        title={t(step.title)}
        description={step.description ? t(step.description) : undefined}
      />
      <div>{step.render({ onComplete, deleteTeamButton: step.placesDeleteTeamButton ? deleteTeamButton : null })}</div>
      {step.showContinueButton && (
        <div>
          <Button onClick={onComplete} size="lg">
            {t`Continue`}
            <ArrowRight className="size-4" />
          </Button>
        </div>
      )}
      {deleteTeamButton && !step.placesDeleteTeamButton && (
        <div>
          {deleteTeamButton}
        </div>
      )}
    </AuthLayout>
  );
}

// A team that is still being onboarded holds nothing worth keeping yet, so it can
// be removed from here instead of finishing setup first.
function DeleteOnboardingTeamButton() {
  const activeTeam = useActiveTeam();
  const canManageTeam = useHasPermission("core.team.manage");
  const teams = useUserStore(x => x.teams);
  const removeTeam = useUserStore(x => x.removeTeam);
  const setActiveTeam = useUserStore(x => x.setActiveTeam);
  const [isDeleting, setIsDeleting] = useState(false);
  const { t } = useTranslation();

  if (!activeTeam || !canManageTeam) {
    return null;
  }

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const response = await authClient.auth.teams[":teamId"].$delete({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      const remainingTeams = teams.filter(team => team.id !== activeTeam.id);
      removeTeam(activeTeam.id);
      setActiveTeam(remainingTeams[0] ?? null);
      toast.success(t`Team deleted successfully`);
    } catch (error) {
      toast.error(error instanceof Error
        ? t`Failed to delete team. ${t(error.message)}`
        : t`Failed to delete team`);
    } finally {
      setIsDeleting(false);
    }
  };

  return <ConfirmDialog
    title={t`Delete Team`}
    description={t`Are you sure you want to delete the team "${activeTeam.name}"? Its setup has not been finished yet. This action cannot be undone.`}
    confirmButtonText={t`Delete Team`}
    onConfirm={handleDelete}
    isLoading={isDeleting}
    trigger={
      <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={isDeleting}>
        <Trash2 className="w-4 h-4" />
        {t`Delete this team`}
      </Button>
    }
  />;
}
