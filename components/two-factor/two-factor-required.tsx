import { AsyncButton } from "@core/components/async-button";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import { Button } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { isOwnTeam, useTeams } from "@core/hooks/user";
import { useUserStore } from "@core/lib/user-store";
import type { Team } from "@core/data/teams";
import type { FunctionComponent } from "react";
import { TwoFactorSection } from "./two-factor-section";

// Enough to get away from this team; every other one is in the team switcher after that
const MAX_OFFERED_TEAMS = 5;

/** What a user without two-factor authentication sees instead of a team that requires it. */
export const TwoFactorRequired: FunctionComponent<{ team: Team }> = ({ team }) => {
  const { t } = useTranslation();
  // Another team that requires it is closed as well. An admin's teams are everyone's, so theirs only without one of their own
  const openTeams = useTeams().filter((other) => !other.requireTwoFactor);
  const ownTeams = openTeams.filter(isOwnTeam);
  const otherTeams = ownTeams.length > 0 ? ownTeams : openTeams.slice(0, MAX_OFFERED_TEAMS);
  const logout = useUserStore((state) => state.logout);
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);

  const signOut = async () => {
    try {
      await logout();
    } catch {
      toast.error(t`Failed to sign out`);
    }
  };

  return (
    <AuthLayout
      action={
        <AsyncButton onClick={signOut} size="sm" variant="outline">
          {t`Sign out`}
        </AsyncButton>
      }
      showAside={false}
      width="medium"
    >
      <AuthHeading
        description={t`Everyone in this team logs in with a second factor. Add a passkey or an authenticator app to continue.`}
        title={t`${team.name} requires two-factor authentication`}
      />

      <TwoFactorSection />

      {otherTeams.length > 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">{t`Or go to another team:`}</p>
          <div className="flex flex-wrap gap-2">
            {otherTeams.map((other) => (
              <Button key={other.id} onClick={() => setActiveTeam(other)} size="sm" variant="outline">
                {other.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </AuthLayout>
  );
};

/** Whether the user can't use their active team until they set up two-factor authentication. */
export const useIsTwoFactorMissing = () =>
  useUserStore(({ activeTeam, twoFactorEnabled, user }) => !!user && !!activeTeam?.requireTwoFactor && !twoFactorEnabled);
