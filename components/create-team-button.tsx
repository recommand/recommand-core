import { Button } from "@core/components/ui/button";
import { useTranslation } from "@core/hooks/use-translation";
import { useStartNewTeam } from "@core/lib/new-team-store";
import { useUserStore } from "@core/lib/user-store";
import { Plus } from "lucide-react";

/**
 * Starts adding a team: its name, then the steps that set it up, each on a
 * page of their own. `variant` and `size` style the button, such as a link in
 * a list of teams.
 */
export function CreateTeamButton({
  variant,
  size,
}: {
  variant?: React.ComponentProps<typeof Button>["variant"];
  size?: React.ComponentProps<typeof Button>["size"];
} = {}) {
  const { t } = useTranslation();
  const startNewTeam = useStartNewTeam();
  const activeTeamId = useUserStore((state) => state.activeTeam?.id ?? null);

  return (
    <Button variant={variant} size={size} onClick={() => startNewTeam(activeTeamId)}>
      <Plus className="size-4" />
      {t`Create team`}
    </Button>
  );
}
