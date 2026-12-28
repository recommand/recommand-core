import { useSettingsPages } from "@core/components/settings-tabs";
import type { NotificationsApi } from "@core/api/notifications";
import { useTranslation } from "@core/hooks/use-translation";
import { NOTIFICATION_SETTINGS_PATH, teamNotificationSettingsPath } from "@core/lib/notifications/settings-path";
import { rc } from "@recommand/lib/client";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

const client = rc<NotificationsApi>("core");

/** The teams the user gets notifications from. Null until known, and in an app without that settings page. */
export function useNotifiedTeamIds() {
  const hasPage = useSettingsPages().some((page) => page.href === NOTIFICATION_SETTINGS_PATH);
  const [teamIds, setTeamIds] = useState<string[] | null>(null);

  useEffect(() => {
    if (!hasPage) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await client.account.teams["notification-preferences"].$get();
        const data = await res.json();
        if (!cancelled && data.success) setTeamIds(data.teamIds);
      } catch {
        // The page works without it, so it is left out
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hasPage]);

  return teamIds;
}

/** Whether the user gets a team's notifications, with the way to where they choose them. */
export function TeamNotificationsLink({ teamId, isOn }: { teamId: string; isOn: boolean }) {
  const { t } = useTranslation();

  return (
    <Link
      to={teamNotificationSettingsPath(teamId)}
      className="w-fit text-xs text-muted-foreground underline decoration-1 underline-offset-2 hover:text-foreground"
    >
      {isOn ? t`Notifications on` : t`Notifications off`}
    </Link>
  );
}
