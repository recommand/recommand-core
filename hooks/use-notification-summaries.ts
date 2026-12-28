import type { NotificationsApi } from "@core/api/notifications";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import type { SummarySettings } from "@core/lib/notifications/summary-schedule";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useEffect, useState } from "react";

const client = rc<NotificationsApi>("core");

export type OwnSummary = SummarySettings & { id: string };

/**
 * The summaries the signed-in user set up in the team. A change shows when it is
 * saved. Adding, saving and removing throw with the reason when they
 * failed.
 */
export function useNotificationSummaries(teamId: string) {
  const { t } = useTranslation();
  const [summaries, setSummaries] = useState<OwnSummary[] | null>(null);
  const [failure, setFailure] = useState<"not-a-member" | "failed" | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await client.account.teams[":teamId"]["notification-summaries"].$get({ param: { teamId } });
        const data = await res.json();
        if (data.success) setSummaries(data.summaries);
        else setFailure(res.status === 403 ? "not-a-member" : "failed");
      } catch {
        setFailure("failed");
      }
    })();
  }, [teamId]);

  const update = (change: (current: OwnSummary[]) => OwnSummary[]) =>
    setSummaries((current) => current && change(current));

  const add = async (settings: SummarySettings) => {
    const res = await client.account.teams[":teamId"]["notification-summaries"].$post({
      json: settings,
      param: { teamId },
    });
    const data = await res.json();
    if (!data.success) throw new Error(stringifyActionFailure(data.errors));
    update((current) => [...current, data.summary]);
  };

  const save = async (summaryId: string, settings: SummarySettings) => {
    const res = await client.account.teams[":teamId"]["notification-summaries"][":summaryId"].$put({
      json: settings,
      param: { summaryId, teamId },
    });
    const data = await res.json();
    if (!data.success) throw new Error(stringifyActionFailure(data.errors));
    update((current) => current.map((entry) => (entry.id === summaryId ? data.summary : entry)));
  };

  const remove = async (summaryId: string) => {
    const res = await client.account.teams[":teamId"]["notification-summaries"][":summaryId"].$delete({
      param: { summaryId, teamId },
    });
    const data = await res.json();
    // Removed in another tab is also removed
    if (!data.success && res.status !== 404) throw new Error(stringifyActionFailure(data.errors));
    update((current) => current.filter((entry) => entry.id !== summaryId));
  };

  /** Emails the user what waits for the summary, as a test, and says whether that worked. */
  const sendTest = async (summaryId: string, email: string) => {
    try {
      const res = await client.account.teams[":teamId"]["notification-summaries"][":summaryId"].test.$post({
        param: { summaryId, teamId },
      });
      const data = await res.json();
      if (data.success) toast.success(t`Test sent to ${email}`);
      else toast.error(stringifyActionFailure(data.errors));
    } catch {
      toast.error(t`The test could not be sent. Try again.`);
    }
  };

  return { summaries, failure, add, save, remove, sendTest };
}
