import { SummarySelect } from "@core/components/notifications/summary-select";
import { Checkbox } from "@core/components/ui/checkbox";
import type { NotificationPreferences } from "@core/hooks/use-notification-preferences";
import type { OwnSummary } from "@core/hooks/use-notification-summaries";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import type { ReactNode } from "react";

type Kind = NotificationPreferences["groups"][number]["kinds"][number];

const cellClassName = "flex shrink-0 items-center justify-center bg-muted";

/**
 * Per notification kind, how the user gets it, in two blocks: the channels that
 * tell them right away, and their summaries. Leave out `summaries` where there is
 * none to choose. The channels are named when there are several. With one summary
 * a kind is in it or not; with several the user picks which.
 */
export function NotificationPreferenceList({
  onToggle,
  preferences: { channels, groups },
  summaries,
}: {
  onToggle: (kind: string, channel: string, on: boolean) => void;
  preferences: NotificationPreferences;
  summaries?: {
    /** When they come, or how to add the first. */
    caption: ReactNode;
    onAdd: () => void;
    onToggle: (kind: string, summaryId: string, on: boolean) => void;
    own: OwnSummary[];
  };
}) {
  const { t, language } = useTranslation();
  const hasSeveralChannels = channels.length > 1;
  const rightAwayClassName = hasSeveralChannels ? "px-2" : "w-20 sm:w-35";
  const channelClassName = cn("flex justify-center", hasSeveralChannels && "w-16");
  const summaryClassName = summaries && summaries.own.length > 1 ? "w-28 px-2 sm:w-40 sm:px-3" : "w-20 sm:w-35";
  const lastKind = groups.at(-1)?.kinds.at(-1)?.kind;

  const summaryChoice = (kind: Kind, { onAdd, onToggle: onToggleSummary, own }: NonNullable<typeof summaries>) => {
    if (own.length > 1) {
      return (
        <SummarySelect
          chosenIds={kind.summaryIds}
          label={kind.label}
          onAdd={onAdd}
          onToggle={(summaryId, on) => onToggleSummary(kind.kind, summaryId, on)}
          summaries={own}
        />
      );
    }
    const [only] = own;
    return (
      <Checkbox
        aria-label={t`${kind.label}: in your summary`}
        checked={only !== undefined && kind.summaryIds.includes(only.id)}
        disabled={!only}
        onCheckedChange={(on) => only && onToggleSummary(kind.kind, only.id, on)}
      />
    );
  };

  const row = (kind: Kind) => (
    <li key={kind.kind} className="flex min-h-14 gap-3">
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 border-t py-2">
        <p className="text-sm font-medium">{kind.label}</p>
        {kind.description && <p className="text-xs text-muted-foreground">{kind.description}</p>}
      </div>
      <div className={cn(cellClassName, rightAwayClassName, "border-t", kind.kind === lastKind && "rounded-b-md")}>
        {channels.map(({ channel, label }) => (
          <div key={channel} className={channelClassName}>
            <Checkbox
              aria-label={hasSeveralChannels ? t`${kind.label}: right away, ${label}` : t`${kind.label}: right away`}
              checked={kind.channels.includes(channel)}
              onCheckedChange={(on) => onToggle(kind.kind, channel, on)}
            />
          </div>
        ))}
      </div>
      {summaries && (
        <div className={cn(cellClassName, summaryClassName, "border-t", kind.kind === lastKind && "rounded-b-md")}>
          {kind.supportsSummary ? (
            summaryChoice(kind, summaries)
          ) : (
            <span className="text-xs text-muted-foreground">
              <span aria-hidden>–</span>
              <span className="sr-only">{t`${kind.label} can't be in a summary`}</span>
            </span>
          )}
        </div>
      )}
    </li>
  );

  return (
    // The language lets the browser break long words, such as the German ones on a phone
    <div className="break-words max-sm:hyphens-auto" lang={language}>
      <div className="flex gap-3">
        <div className="min-w-0 flex-1" />
        <div className={cn(cellClassName, rightAwayClassName, "flex-col justify-start gap-0.5 rounded-t-md py-3 text-center")}>
          <p className="max-w-full px-1 text-sm font-title">{t`Right away`}</p>
          <p className="px-1 text-xs text-muted-foreground">{t`As soon as it happens`}</p>
          {hasSeveralChannels && (
            <div className="mt-2 flex text-xs">
              {channels.map(({ channel, label }) => (
                <span key={channel} className={channelClassName}>
                  {label}
                </span>
              ))}
            </div>
          )}
        </div>
        {summaries && (
          <div className={cn(cellClassName, summaryClassName, "flex-col justify-start gap-0.5 rounded-t-md py-3 text-center")}>
            <p className="max-w-full px-1 text-sm font-title">{t`Summary`}</p>
            <div className="max-w-full px-1 text-xs text-muted-foreground">{summaries.caption}</div>
          </div>
        )}
      </div>
      {groups.map((group) => (
        <section key={group.group}>
          {groups.length > 1 && <h3 className="py-2 text-xs text-muted-foreground">{group.group}</h3>}
          <ul>{group.kinds.map(row)}</ul>
        </section>
      ))}
    </div>
  );
}
