import { NotificationPreferenceList } from "@core/components/notifications/notification-preference-list";
import { PageTemplate } from "@core/components/page-template";
import { Section } from "@core/components/section";
import { SettingsTabs } from "@core/components/settings-tabs";
import { Skeleton } from "@core/components/ui/skeleton";
import { useNotificationPreferences } from "@core/hooks/use-notification-preferences";
import { useTranslation } from "@core/hooks/use-translation";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { NOTIFICATION_SETTINGS_UI_CONFIG, type NotificationSettingsUIConfig } from "@core/lib/notification-settings-ui-config";
import { useUIConfig } from "@core/lib/ui-config-store";
import { StatusMessage } from "@recommand/components/status-feedback";
import { BellOff } from "lucide-react";

const EMPTY_UI_CONFIG: NotificationSettingsUIConfig = {};

/** The signed-in user's own notifications in the active team. */
export default function Page() {
  const { t } = useTranslation();
  const { aside } = useUIConfig<NotificationSettingsUIConfig>(NOTIFICATION_SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const team = useActiveTeam();

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Settings` }, { label: t`Notifications` }]}
      title={t`Settings`}
      description={team ? t`${team.name} · your own notifications in this team` : undefined}
    >
      <div className="flex flex-col gap-6">
        <SettingsTabs />
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,3fr)]">
          {/* Another team starts over, so nothing of the previous one is shown or saved in it */}
          {team ? <OwnNotifications key={team.id} teamId={team.id} /> : <Skeleton className="h-40 w-full" />}
          {aside}
        </div>
      </div>
    </PageTemplate>
  );
}

function OwnNotifications({ teamId }: { teamId: string }) {
  const { t } = useTranslation();
  const user = useUser();
  const { coverage } = useUIConfig<NotificationSettingsUIConfig>(NOTIFICATION_SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const { preferences, failure, toggleChannel } = useNotificationPreferences(teamId);

  if (failure === "not-a-member") {
    return (
      <p className="text-sm text-muted-foreground">
        {t`You are not a member of this team, so you have no notifications in it.`}
      </p>
    );
  }
  if (failure) {
    return (
      <StatusMessage
        tone="error"
        icon={BellOff}
        title={t`Your notifications could not be loaded`}
        description={t`Reload the page to try again.`}
      />
    );
  }
  if (!preferences) {
    return <Skeleton className="h-40 w-full" />;
  }

  const kinds = preferences.groups.flatMap((group) => group.kinds);

  return (
    <Section
      title={t`Your notifications`}
      description={[t`By email to ${user?.email ?? ""}.`, coverage].filter(Boolean).join(" ")}
    >
      {kinds.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t`There is nothing you can turn on in this team. Notifications can need a permission you do not have here.`}
        </p>
      ) : (
        <>
          <NotificationPreferenceList
            onToggle={toggleChannel}
            preferences={preferences}
            showHeadings={preferences.groups.length > 1 || preferences.channels.length > 1}
          />
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {kinds.some((kind) => kind.channels.length > 0)
              ? t`Changes are saved at once.`
              : t`Everything is off. You get no notifications from this team until you turn one on.`}
          </p>
        </>
      )}
    </Section>
  );
}
