import { ConfirmDialog } from "@core/components/confirm-dialog";
import { Section } from "@core/components/section";
import { Button } from "@core/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@core/components/ui/dropdown-menu";
import type { OwnSummary } from "@core/hooks/use-notification-summaries";
import { useTranslation } from "@core/hooks/use-translation";
import { MAX_SUMMARIES } from "@core/lib/notifications/summary-schedule";
import { describeSummarySchedule } from "@core/lib/notifications/summary-text";
import { MoreHorizontal, Plus } from "lucide-react";
import { useState } from "react";

/** The summaries the signed-in user set up in a team. */
export function SummariesCard({
  onAdd,
  onEdit,
  onRemove,
  onTest,
  summaries,
}: {
  onAdd: () => void;
  onEdit: (summary: OwnSummary) => void;
  onRemove: (summaryId: string) => Promise<unknown>;
  onTest: (summaryId: string) => void;
  summaries: OwnSummary[];
}) {
  const { t } = useTranslation();

  return (
    <Section
      title={t`Your summaries`}
      description={t`A regular email that bundles the topics you choose.`}
      action={
        summaries.length < MAX_SUMMARIES && (
          <Button aria-label={t`Add a summary`} onClick={onAdd} size="sm" variant="outline">
            <Plus />
            {t`Add`}
          </Button>
        )
      }
    >
      {summaries.length > 0 && (
        <ul className="-mb-2 divide-y border-t">
          {summaries.map((summary) => (
            <SummaryRow
              key={summary.id}
              onEdit={() => onEdit(summary)}
              onRemove={() => onRemove(summary.id)}
              onTest={() => onTest(summary.id)}
              summary={summary}
            />
          ))}
        </ul>
      )}
      {summaries.length >= MAX_SUMMARIES && (
        <p className="text-xs text-muted-foreground">{t`You can have up to ${MAX_SUMMARIES} summaries in a team.`}</p>
      )}
    </Section>
  );
}

function SummaryRow({
  onEdit,
  onRemove,
  onTest,
  summary,
}: {
  onEdit: () => void;
  onRemove: () => Promise<unknown>;
  onTest: () => void;
  summary: OwnSummary;
}) {
  const { t, language } = useTranslation();
  const [isRemoving, setIsRemoving] = useState(false);
  const menuLabel = t`Actions for ${summary.name}`;

  return (
    <li className="group relative flex items-center gap-3 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button
          type="button"
          aria-label={t`Edit ${summary.name}`}
          // The whole row opens it, except for the menu
          className="truncate text-left text-sm font-medium outline-none group-hover:underline after:absolute after:inset-x-0 after:inset-y-1 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
          onClick={onEdit}
        >
          {summary.name}
        </button>
        <p className="text-xs text-muted-foreground">{describeSummarySchedule(summary, t, language)}</p>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={menuLabel}
              className="relative z-10 text-muted-foreground"
              size="icon-sm"
              title={menuLabel}
              variant="ghost"
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={onEdit}>{t`Edit`}</DropdownMenuItem>
          <DropdownMenuItem onClick={onTest}>{t`Send me a test`}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setIsRemoving(true)}>
            {t`Remove`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        confirmButtonText={t`Remove`}
        description={t`You no longer get this summary. Notifications you get right away stay as they are.`}
        onConfirm={onRemove}
        onOpenChange={setIsRemoving}
        open={isRemoving}
        title={t`Remove ${summary.name}`}
      />
    </li>
  );
}
