import type { Auth } from "@core/api/auth";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { Switch } from "@core/components/ui/switch";
import { toast } from "@core/components/ui/sonner";
import type { Team } from "@core/data/teams";
import { useTranslation } from "@core/hooks/use-translation";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { type FunctionComponent, useState } from "react";
import { Link } from "react-router-dom";

const client = rc<Auth>("core");

/** Whether every member needs two-factor authentication to use the team, for who manages it. */
export const TwoFactorRequirement: FunctionComponent<{
  /** How many members don't have it; null while that isn't known. */
  lackingCount: number | null;
  onChanged: () => Promise<void>;
  team: Team;
}> = ({ lackingCount, onChanged, team }) => {
  const { t } = useTranslation();
  // Whoever turns it on without having it would lock themselves out
  const canTurnOn = useUserStore((state) => state.twoFactorEnabled);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const save = async (requireTwoFactor: boolean) => {
    const response = await client.auth.teams[":teamId"].$put({ json: { requireTwoFactor }, param: { teamId: team.id } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    await onChanged();
    toast.success(requireTwoFactor ? t`Two-factor authentication is now required` : t`Two-factor authentication is no longer required`);
  };

  const lacking =
    lackingCount === null || lackingCount === 0
      ? null
      : lackingCount === 1
        ? t`1 member doesn't have it yet`
        : t`${lackingCount} members don't have it yet`;

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
      <div className="flex flex-col gap-0.5">
        <label className="text-sm font-semibold" htmlFor="require-two-factor">
          {t`Require two-factor authentication`}
        </label>
        <span className="text-xs text-pretty text-muted-foreground" id="require-two-factor-help">
          {team.requireTwoFactor || canTurnOn ? (
            <>
              {t`Members need a passkey or an authenticator app to use this team`}
              {lacking ? ` · ${lacking}` : null}
            </>
          ) : (
            <>
              {t`Set up two-factor authentication for your own account first.`}{" "}
              <Link className="underline underline-offset-4" to="/account">
                {t`Go to your account`}
              </Link>
            </>
          )}
        </span>
      </div>
      <Switch
        aria-describedby="require-two-factor-help"
        checked={team.requireTwoFactor}
        disabled={!team.requireTwoFactor && !canTurnOn}
        id="require-two-factor"
        onCheckedChange={() => setIsConfirmOpen(true)}
      />
      <ConfirmDialog
        confirmButtonText={team.requireTwoFactor ? t`Stop requiring it` : t`Require it`}
        description={
          team.requireTwoFactor
            ? t`Members can use this team with only their password again.`
            : t`Members without it lose access to this team until they set it up, and so do the apps they connected. API keys keep working.`
        }
        onConfirm={() => save(!team.requireTwoFactor)}
        onOpenChange={setIsConfirmOpen}
        open={isConfirmOpen}
        title={team.requireTwoFactor ? t`Stop requiring two-factor authentication` : t`Require two-factor authentication`}
        variant="default"
      >
        {!team.requireTwoFactor && lacking ? <p className="text-sm text-warning-foreground">{lacking}</p> : null}
      </ConfirmDialog>
    </div>
  );
};
