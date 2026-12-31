import { useState, type FormEvent } from "react";
import { ArrowRight, Loader2, X } from "lucide-react";
import type { Auth } from "@core/api/auth";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@core/components/ui/alert-dialog";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { toast } from "@core/components/ui/sonner";
import { Spinner } from "@core/components/ui/spinner";
import { useActiveTeam, useHasPermission } from "@core/hooks/user";
import { useTranslation } from "@core/hooks/use-translation";
import { CORE_ONBOARDING_STEPS } from "@core/lib/onboarding-steps";
import { useOnboardingSteps } from "@core/lib/onboarding-store";
import { useIsNamingNewTeam, useNewTeamReturnTeam, useStopNamingNewTeam } from "@core/lib/new-team-store";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";

const client = rc<Auth>("core");

/** The steps that set up a team added later, in the order the panel lists them. */
export function useNewTeamSteps() {
  return useOnboardingSteps().filter((step) => step.scope === "team");
}

/** Where a step stands among the steps that set up a team added later, such as "Step 02 of 04". */
export function useNewTeamStepLabel(stepId: string): string | undefined {
  const { t } = useTranslation();
  const steps = useNewTeamSteps();
  const index = steps.findIndex((step) => step.id === stepId);
  if (index < 0) {
    return undefined;
  }
  return t`Step ${String(index + 1).padStart(2, "0")} of ${String(steps.length).padStart(2, "0")}`;
}

/**
 * Leaves the setup of a team added later. While the team is being named it
 * does not exist yet, so this only closes the page. Once it exists, the user
 * chooses to delete it or to keep it and finish its setup later, by picking it
 * in the team switcher; either way they go back to the team they came from.
 */
export function NewTeamCancelButton() {
  const { t } = useTranslation();
  const returnTeam = useNewTeamReturnTeam();
  const isNaming = useIsNamingNewTeam();
  const stopNaming = useStopNamingNewTeam();
  const activeTeam = useActiveTeam();
  const canManageTeam = useHasPermission("core.team.manage");
  const teams = useUserStore((state) => state.teams);
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);
  const removeTeam = useUserStore((state) => state.removeTeam);
  const [isOpen, setIsOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancelButton = (onClick?: () => void) => (
    <Button variant="outline" size="sm" onClick={onClick}>
      {t`Cancel`}
      <X className="size-3.5 text-muted-foreground" />
    </Button>
  );

  if (isNaming) {
    return cancelButton(stopNaming);
  }

  if (!activeTeam) {
    return null;
  }

  // Without the right to delete the team, leaving keeps it.
  if (!canManageTeam) {
    return returnTeam ? cancelButton(() => setActiveTeam(returnTeam)) : null;
  }

  const keep = () => {
    setIsOpen(false);
    if (returnTeam) {
      setActiveTeam(returnTeam);
    }
  };

  const deleteTeam = async () => {
    setError(null);
    setIsDeleting(true);
    try {
      const response = await client.auth.teams[":teamId"].$delete({ param: { teamId: activeTeam.id } });
      const json = await response.json();
      if (!json.success) {
        setError(t(stringifyActionFailure(json.errors)));
        return;
      }
      const remainingTeams = teams.filter((team) => team.id !== activeTeam.id);
      removeTeam(activeTeam.id);
      setActiveTeam(returnTeam ?? remainingTeams[0] ?? null);
      setIsOpen(false);
      toast.success(t`Team deleted successfully`);
    } catch {
      setError(t`Something went wrong. Try again.`);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && isDeleting) return;
        setIsOpen(next);
        if (!next) setError(null);
      }}
    >
      <AlertDialogTrigger render={cancelButton()} />
      {/* Wider than other confirmations, since it has three buttons */}
      <AlertDialogContent className="data-[size=default]:sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Stop setting up ${activeTeam.name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {returnTeam
              ? t`Delete the team, or keep it and finish its setup later from the team switcher. Either way you go back to ${returnTeam.name}.`
              : t`Delete the team, or keep it and finish its setup later from the team switcher.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>{t`Continue setup`}</AlertDialogCancel>
          {returnTeam && (
            <Button variant="outline" onClick={keep} disabled={isDeleting}>
              {t`Keep for later`}
            </Button>
          )}
          <Button variant="destructive-solid" onClick={deleteTeam} disabled={isDeleting}>
            {isDeleting && <Spinner aria-hidden />}
            {t`Delete team`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The first step of adding a team: its name. The team is created when the
 * name is given, and the steps that set it up follow.
 */
export default function NewTeamName() {
  const { t } = useTranslation();
  const fetchUser = useUserStore((state) => state.fetchUser);
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);
  const stopNaming = useStopNamingNewTeam();
  const returnTeam = useNewTeamReturnTeam();
  const steps = useNewTeamSteps();
  const stepLabel = useNewTeamStepLabel(CORE_ONBOARDING_STEPS.TEAM_NAME);
  const activeStep = Math.max(0, steps.findIndex((step) => step.id === CORE_ONBOARDING_STEPS.TEAM_NAME));
  const [name, setName] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    setIsSaving(true);
    try {
      const response = await client.auth.teams.$post({ json: { name: trimmed } });
      const json = await response.json();
      if (!json.success) {
        toast.error(t(stringifyActionFailure(json.errors)));
        return;
      }
      // The whole user, not only the teams: the new team's permissions and
      // its completed name step come with it.
      await fetchUser();
      setActiveTeam({
        ...json.data,
        createdAt: new Date(json.data.createdAt),
        updatedAt: new Date(json.data.updatedAt || json.data.createdAt),
      });
      stopNaming();
    } catch {
      toast.error(t`Failed to create the team`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AuthLayout activeStep={activeStep} width="wide" steps="new-team" action={<NewTeamCancelButton />}>
      <AuthHeading
        eyebrow={stepLabel}
        title={t`Name your new team`}
        description={
          returnTeam
            ? t`A team has its own companies, API keys, members and billing. You stay a member of ${returnTeam.name}.`
            : t`A team has its own companies, API keys, members and billing.`
        }
      />
      <form onSubmit={create} className="flex flex-col items-start gap-6">
        <div className="flex w-full flex-col gap-2">
          <Label htmlFor="new-team-name">{t`Team name`}</Label>
          <Input
            id="new-team-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
            autoComplete="off"
            maxLength={100}
            aria-describedby="new-team-name-hint"
          />
          <p id="new-team-name-hint" className="text-xs text-muted-foreground">
            {t`Usually the name of the business unit or client. You can change it later in team settings.`}
          </p>
        </div>
        <Button type="submit" size="lg" disabled={!name.trim() || isSaving}>
          {isSaving ? <Loader2 className="size-4 animate-spin" /> : null}
          {t`Continue`}
          {isSaving ? null : <ArrowRight className="size-4" />}
        </Button>
      </form>
    </AuthLayout>
  );
}
