import { CreateTeamDialog } from "@core/components/team-dialogs";
import { Button } from "@core/components/ui/button";
import { useTranslation } from "@core/hooks/use-translation";
import { Plus } from "lucide-react";

/**
 * Opens the dialog to create a team and switches to it. `variant` and `size`
 * style the button, such as a link in a list of teams.
 */
export function CreateTeamButton({
  variant,
  size,
}: {
  variant?: React.ComponentProps<typeof Button>["variant"];
  size?: React.ComponentProps<typeof Button>["size"];
} = {}) {
  const { t } = useTranslation();

  return (
    <CreateTeamDialog
      trigger={
        <Button variant={variant} size={size}>
          <Plus className="size-4" />
          {t`Create team`}
        </Button>
      }
    />
  );
}
