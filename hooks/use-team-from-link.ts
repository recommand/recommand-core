import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { useTeams, useUser } from "@core/hooks/user";
import { TEAM_PARAM } from "@core/lib/notifications/settings-path";
import { useUserStore } from "@core/lib/user-store";
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Makes the team a link names the active one. True until that is done, so that
 * the page doesn't show first what it finds in another team.
 */
export function useTeamFromLink() {
  const { t } = useTranslation();
  const user = useUser();
  const teams = useTeams();
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);
  const [searchParams, setSearchParams] = useSearchParams();
  const teamId = searchParams.get(TEAM_PARAM);

  useEffect(() => {
    if (!teamId || !user) return;
    const team = teams.find((entry) => entry.id === teamId);
    if (team) setActiveTeam(team);
    else toast.error(t`You are not a member of the team in this link`);
    // Out of the address, so it doesn't undo a later switch to another team
    setSearchParams(
      (params) => {
        params.delete(TEAM_PARAM);
        return params;
      },
      { replace: true }
    );
  }, [setActiveTeam, setSearchParams, t, teamId, teams, user]);

  return user !== null && teamId !== null;
}
