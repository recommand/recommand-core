import { NotificationPreferenceList } from "@core/components/notifications/notification-preference-list";
import { Section } from "@core/components/section";
import { toast } from "@core/components/ui/sonner";
import { useNotificationPreferences } from "@core/hooks/use-notification-preferences";
import { useTranslation } from "@core/hooks/use-translation";
import { useEffect } from "react";

/** The notifications a user sets once for their account. Shown in the account settings, while there are any. */
export function NotificationPreferencesCard() {
  const { t } = useTranslation();
  const { preferences, failure, toggleChannel } = useNotificationPreferences(null);

  useEffect(() => {
    if (failure) toast.error(t`Could not load notification preferences`);
  }, [failure, t]);

  if (!preferences || preferences.groups.length === 0) {
    return null;
  }

  return (
    <div id="notifications">
      <Section
        title={t`Notifications`}
        description={t`Choose how you hear about what needs your attention.`}
        className="gap-6"
      >
        <NotificationPreferenceList onToggle={toggleChannel} preferences={preferences} showHeadings />
      </Section>
    </div>
  );
}
