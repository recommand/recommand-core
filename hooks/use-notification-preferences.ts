import type { NotificationsApi } from "@core/api/notifications";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useCallback, useEffect, useRef, useState } from "react";

const client = rc<NotificationsApi>("core");

export type NotificationPreferences = {
  channels: Array<{ channel: string; label: string }>;
  groups: Array<{
    group: string;
    kinds: Array<{ kind: string; label: string; description: string | null; channels: string[] }>;
  }>;
};

/**
 * The signed-in user's own notification choices: in one team, or with `null`
 * those for their whole account. A change shows at once and is saved in the
 * background, one at a time so the last one wins.
 */
export function useNotificationPreferences(teamId: string | null) {
  const { t } = useTranslation();
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [failure, setFailure] = useState<"not-a-member" | "failed" | null>(null);
  // With every change so far, also those not rendered yet
  const latest = useRef<NotificationPreferences | null>(null);
  const saves = useRef<Promise<void>>(Promise.resolve());

  const show = useCallback((next: NotificationPreferences) => {
    latest.current = next;
    setPreferences(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = teamId
        ? await client.account.teams[":teamId"]["notification-preferences"].$get({ param: { teamId } })
        : await client.account["notification-preferences"].$get();
      const data = await res.json();
      if (data.success) {
        show(data);
        setFailure(null);
      } else {
        setFailure(res.status === 403 ? "not-a-member" : "failed");
      }
    } catch {
      setFailure("failed");
    }
  }, [show, teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (kind: string, channels: string[]) => {
    try {
      const res = teamId
        ? await client.account.teams[":teamId"]["notification-preferences"][":kind"].$put({ param: { teamId, kind }, json: { channels } })
        : await client.account["notification-preferences"][":kind"].$put({ param: { kind }, json: { channels } });
      const data = await res.json();
      if (data.success) return;
      toast.error(stringifyActionFailure(data.errors));
    } catch {
      toast.error(t`Could not save the notification preference`);
    }
    await load();
  };

  const toggle = (kind: string, channel: string, on: boolean) => {
    const current = latest.current?.groups.flatMap((group) => group.kinds).find((entry) => entry.kind === kind);
    if (!latest.current || !current) return;
    const others = current.channels.filter((value) => value !== channel);
    const channels = on ? [...others, channel] : others;
    show({
      ...latest.current,
      groups: latest.current.groups.map((group) => ({
        ...group,
        kinds: group.kinds.map((entry) => (entry.kind === kind ? { ...entry, channels } : entry)),
      })),
    });
    saves.current = saves.current.then(() => save(kind, channels));
  };

  return { preferences, failure, toggle };
}
