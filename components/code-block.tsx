import { Button } from '@core/components/ui/button';
import { toast } from '@core/components/ui/sonner';
import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import { Copy } from 'lucide-react';

/**
 * A short piece of code or machine text, such as a request or a payload, in
 * the monospace font on a muted ground. `copyable` adds a copy button.
 */
export function CodeBlock({
  code,
  copyable,
  className,
}: {
  code: string;
  copyable?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    // The copy button sits beside the code, not over it, so a line that scrolls
    // sideways never runs under the button.
    <div className={cn('flex items-start rounded-md bg-muted', className)}>
      <pre className="min-w-0 flex-1 overflow-x-auto p-3 font-mono text-xs leading-relaxed whitespace-pre">{code}</pre>
      {copyable && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="mt-1.5 mr-1.5 shrink-0 text-muted-foreground"
          onClick={() => {
            navigator.clipboard.writeText(code);
            toast.success(t`Copied to clipboard`);
          }}
          aria-label={t`Copy`}
          title={t`Copy`}
        >
          <Copy className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
