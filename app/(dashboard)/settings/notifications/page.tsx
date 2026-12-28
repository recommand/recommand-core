import { NotificationPreferenceList } from "@core/components/notifications/notification-preference-list";
import { SummariesCard } from "@core/components/notifications/summaries-card";
import { SummaryDialog } from "@core/components/notifications/summary-dialog";
import { PageTemplate } from "@core/components/page-template";
import { Section } from "@core/components/section";
import { SettingsTabs } from "@core/components/settings-tabs";
import { Skeleton } from "@core/components/ui/skeleton";
import { useNotificationPreferences } from "@core/hooks/use-notification-preferences";
import { useNotificationSummaries, type OwnSummary } from "@core/hooks/use-notification-summaries";
import { useTranslation } from "@core/hooks/use-translation";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { formatWeekday } from "@core/lib/date-format";
import { NOTIFICATION_SETTINGS_UI_CONFIG, type NotificationSettingsUIConfig } from "@core/lib/notification-settings-ui-config";
import { useUIConfig } from "@core/lib/ui-config-store";
import { StatusMessage } from "@recommand/components/status-feedback";
import { BellOff } from "lucide-react";
import { useState } from "react";

const EMPTY_UI_CONFIG: NotificationSettingsUIConfig = {};

/** The signed-in user's own notifications and summaries in the active team. */
export default function Page() {
  const { t } = useTranslation();
  const team = useActiveTeam();

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Settings` }, { label: t`Notifications` }]}
      title={t`Settings`}
      description={team ? t`${team.name} · your own notifications in this team` : undefined}
    >
      <div className="flex flex-col gap-6">
        <SettingsTabs />
        {/* Another team starts over, so nothing of the previous one is shown or saved in it */}
        {team ? <TeamNotifications key={team.id} teamId={team.id} /> : <Skeleton className="h-40 w-full" />}
      </div>
    </PageTemplate>
  );
}

function TeamNotifications({ teamId }: { teamId: string }) {
  const user = useUser();
  const { aside } = useUIConfig<NotificationSettingsUIConfig>(NOTIFICATION_SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const { summaries, failure, add, save, remove, sendTest } = useNotificationSummaries(teamId);
  // Which summary the dialog is about, null for a new one. Every opening starts over.
  const [dialog, setDialog] = useState<{ isOpen: boolean; opening: number; summary: OwnSummary | null }>({
    isOpen: false,
    opening: 0,
    summary: null,
  });
  const openDialog = (summary: OwnSummary | null) =>
    setDialog(({ opening }) => ({ isOpen: true, opening: opening + 1, summary }));
  const addSummary = () => openDialog(null);

  if (failure === "failed") {
    return <LoadingFailed />;
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
      {failure ? (
        <NotAMember />
      ) : summaries ? (
        <OwnNotifications onAddSummary={addSummary} summaries={summaries} teamId={teamId} />
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
      <div className="flex flex-col gap-4">
        {summaries ? (
          <SummariesCard
            onAdd={addSummary}
            onEdit={openDialog}
            onRemove={remove}
            onTest={(summaryId) => void sendTest(summaryId, user?.email ?? "")}
            summaries={summaries}
          />
        ) : (
          !failure && <Skeleton className="h-40 w-full" />
        )}
        {aside}
      </div>
      {summaries && (
        <SummaryDialog
          key={dialog.opening}
          isOpen={dialog.isOpen}
          onOpenChange={(isOpen) => setDialog((current) => ({ ...current, isOpen }))}
          onSave={(settings) => (dialog.summary ? save(dialog.summary.id, settings) : add(settings))}
          summaries={summaries}
          summary={dialog.summary}
        />
      )}
    </div>
  );
}

/** An admin can open every team, but has notifications only in their own. */
function NotAMember() {
  const { t } = useTranslation();

  return (
    <p className="text-sm text-muted-foreground">
      {t`You are not a member of this team, so you have no notifications in it.`}
    </p>
  );
}

function LoadingFailed() {
  const { t } = useTranslation();

  return (
    <StatusMessage
      tone="error"
      icon={BellOff}
      title={t`Your notifications could not be loaded`}
      description={t`Reload the page to try again.`}
    />
  );
}

function OwnNotifications({
  onAddSummary,
  summaries,
  teamId,
}: {
  onAddSummary: () => void;
  summaries: OwnSummary[];
  teamId: string;
}) {
  const { t, language } = useTranslation();
  const user = useUser();
  const { coverage } = useUIConfig<NotificationSettingsUIConfig>(NOTIFICATION_SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const { preferences, failure, toggleChannel, toggleSummary } = useNotificationPreferences(
    teamId,
    summaries.map((summary) => summary.id)
  );

  if (failure === "not-a-member") {
    return <NotAMember />;
  }
  if (failure) {
    return <LoadingFailed />;
  }
  if (!preferences) {
    return <Skeleton className="h-40 w-full" />;
  }

  const email = user?.email ?? "";
  const [first] = summaries;
  const description = first
    ? t`Sent to ${email}, right away, in a summary, or both.`
    : t`Sent to ${email} as soon as something happens. Add a summary to also get a regular overview.`;

  return (
    <Section title={t`Your notifications`} description={[description, coverage].filter(Boolean).join(" ")}>
      {preferences.groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t`There is nothing you can turn on in this team. Notifications can need a permission you do not have here.`}
        </p>
      ) : (
        <>
          <NotificationPreferenceList
            onToggle={toggleChannel}
            preferences={preferences}
            summaries={{
              caption: !first ? (
                <AddFirstSummary onAdd={onAddSummary} />
              ) : summaries.length > 1 ? (
                t`On your schedule`
              ) : first.frequency === "weekly" ? (
                t`Every ${formatWeekday(first.weekday, language)}`
              ) : (
                t`Every weekday`
              ),
              onAdd: onAddSummary,
              onToggle: toggleSummary,
              own: summaries,
            }}
          />
          <p className="text-xs text-muted-foreground">
            {t`You don't hear about a topic with nothing chosen. Several problems at once arrive as one email per topic, at most every 15 minutes.`}
          </p>
        </>
      )}
    </Section>
  );
}

/** Says that there is no summary yet, and adds the first. */
function AddFirstSummary({ onAdd }: { onAdd: () => void }) {
  const { t } = useTranslation();

  return (
    <>
      {t`None yet`}
      <button
        type="button"
        className="block w-full font-medium text-foreground underline decoration-1 underline-offset-2"
        onClick={onAdd}
      >
        {t`Add a summary`}
      </button>
    </>
  );
}
