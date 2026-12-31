import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@core/components/ui/dropdown-menu";
import type { OwnSummary } from "@core/hooks/use-notification-summaries";
import { useTranslation } from "@core/hooks/use-translation";
import { MAX_SUMMARIES } from "@core/lib/notifications/summary-schedule";
import { describeSummarySchedule } from "@core/lib/notifications/summary-text";
import { cn } from "@core/lib/utils";
import { ChevronDown, Plus } from "lucide-react";

/** Picks which of the user's summaries a notification kind is in. It stays open, so several can be ticked. */
export function SummarySelect({
  chosenIds,
  label,
  onAdd,
  onToggle,
  summaries,
}: {
  chosenIds: string[];
  /** The kind it is about, for assistive technology. */
  label: string;
  onAdd: () => void;
  onToggle: (summaryId: string, on: boolean) => void;
  summaries: OwnSummary[];
}) {
  const { t, language } = useTranslation();
  const names = summaries.filter((summary) => chosenIds.includes(summary.id)).map((summary) => summary.name);
  const all = names.join(", ") || t`None`;
  const more = names.length - 1;
  // Two short names still fit when there is room. Otherwise the first and a count, as a cut-off list hides how many there are.
  const twoFit = names.length === 2 && all.length <= 16;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`${label}, in summaries: ${all}`}
        className={cn(
          "@container flex h-control-sm w-full min-w-0 items-center gap-1 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-popup-open:border-ring",
          names.length === 0 && "text-muted-foreground"
        )}
      >
        {twoFit && <span className="hidden truncate @min-[6rem]:inline">{all}</span>}
        <span className={cn("flex min-w-0 gap-1", twoFit && "@min-[6rem]:hidden")}>
          <span className="truncate">{names[0] ?? all}</span>
          {more > 0 && <span className="shrink-0">+{more}</span>}
        </span>
        <ChevronDown className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72 min-w-56">
        {summaries.map((summary) => (
          <DropdownMenuCheckboxItem
            key={summary.id}
            checked={chosenIds.includes(summary.id)}
            className="items-start"
            onCheckedChange={(on) => onToggle(summary.id, on)}
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{summary.name}</span>
              <span className="text-xs text-muted-foreground">{describeSummarySchedule(summary, t, language)}</span>
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        {summaries.length < MAX_SUMMARIES && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onAdd}>
              <Plus />
              {t`Add a summary`}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
