import { toast } from "@core/components/ui/sonner";
import { shortenId } from "@core/lib/shorten-id";
import { cn } from "@core/lib/utils";
import { Copy } from "lucide-react";

/**
 * An ID in a table cell that copies itself on click. The click does not reach
 * the row, so it copies without opening the row.
 */
export function CopyIdCell({
  value,
  display = shortenId(value),
  label,
  message,
  className,
}: {
  value: string;
  /** What the cell shows; defaults to a shortened ID while the full value is copied. */
  display?: string;
  /** Names the action, such as "Copy company ID". */
  label: string;
  /** The confirmation shown once copied. */
  message: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-sm font-mono text-sm text-foreground/80 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      onClick={(event) => {
        event.stopPropagation();
        navigator.clipboard.writeText(value);
        toast.success(message);
      }}
      title={`${label}: ${value}`}
      aria-label={label}
    >
      <span className="truncate">{display}</span>
      <Copy className="size-3 shrink-0 text-muted-foreground" />
    </button>
  );
}
