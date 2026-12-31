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
    kinds: Array<{
      kind: string;
      label: string;
      description: string | null;
      channels: string[];
      supportsSummary: boolean;
      summaryIds: string[];
    }>;
  }>;
};

/** How the user gets a kind: the channels that tell them right away, and the summaries it is in. */
type Choice = Pick<NotificationPreferences["groups"][number]["kinds"][number], "channels" | "summaryIds">;

const NO_SUMMARIES: string[] = [];

/**
 * The signed-in user's own notification choices: in one team, or with `null`
 * those for their whole account. A change shows at once and is saved in the
 * background, one at a time so the last one wins. `ownSummaryIds` are the
 * summaries the user has now: one they removed is no longer saved with a kind.
 */
export function useNotificationPreferences(teamId: string | null, ownSummaryIds = NO_SUMMARIES) {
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

  const save = async (kind: string, { channels, summaryIds }: Choice) => {
    try {
      const res = teamId
        ? await client.account.teams[":teamId"]["notification-preferences"][":kind"].$put({ param: { teamId, kind }, json: { channels, summaryIds } })
        : await client.account["notification-preferences"][":kind"].$put({ param: { kind }, json: { channels } });
      const data = await res.json();
      if (data.success) return;
      toast.error(stringifyActionFailure(data.errors));
    } catch {
      toast.error(t`Could not save the notification preference`);
    }
    await load();
  };

  const change = (kind: string, getChange: (current: Choice) => Partial<Choice>) => {
    const current = latest.current?.groups.flatMap((group) => group.kinds).find((entry) => entry.kind === kind);
    if (!latest.current || !current) return;
    const changed = { ...current, ...getChange(current) };
    const next = { ...changed, summaryIds: changed.summaryIds.filter((id) => ownSummaryIds.includes(id)) };
    show({
      ...latest.current,
      groups: latest.current.groups.map((group) => ({
        ...group,
        kinds: group.kinds.map((entry) => (entry.kind === kind ? next : entry)),
      })),
    });
    saves.current = saves.current.then(() => save(kind, next));
  };

  const toggleChannel = (kind: string, channel: string, on: boolean) =>
    change(kind, ({ channels }) => {
      const others = channels.filter((value) => value !== channel);
      return { channels: on ? [...others, channel] : others };
    });

  const toggleSummary = (kind: string, summaryId: string, on: boolean) =>
    change(kind, ({ summaryIds }) => {
      const others = summaryIds.filter((id) => id !== summaryId);
      return { summaryIds: on ? [...others, summaryId] : others };
    });

  return { preferences, failure, toggleChannel, toggleSummary };
}
