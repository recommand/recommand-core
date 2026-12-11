import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@core/components/ui/collapsible';
import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import { ChevronRight } from 'lucide-react';
import { createContext, useContext, useRef, type ReactNode } from 'react';

/**
 * Inside it, a `FormField` that showed an error keeps that line's space once the
 * error is fixed, so the fields below do not move while the user works through
 * a list of problems. A form that reports all of its problems at once uses it.
 */
export const KeepFieldErrorSpace = createContext(false);

/**
 * The look of a field's label, and of the small headings of a detail view: the
 * theme's table-head type, muted, in the theme's case for table heads.
 */
export const fieldLabelClassName =
  'text-table-head text-muted-foreground [text-transform:var(--table-head-transform)]';

/**
 * A field's label. `optional` adds a muted "(optional)"; required fields carry
 * no mark of their own.
 */
export function FormLabel({
  htmlFor,
  optional,
  children,
  className,
}: {
  htmlFor?: string;
  optional?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <label htmlFor={htmlFor} className={cn('block', fieldLabelClassName, className)}>
      {children}
      {optional && (
        <span className="font-normal tracking-normal [text-transform:none]"> {t`(optional)`}</span>
      )}
    </label>
  );
}

/**
 * A field: its label, the control, then a line of help and the error, both
 * below the control. Give the control the `id` that `htmlFor` names; the help
 * has the id `<htmlFor>-help` and the error `<htmlFor>-error`, for the
 * control's `aria-describedby`.
 */
export function FormField({
  label,
  htmlFor,
  optional,
  help,
  error,
  children,
  className,
}: {
  label: ReactNode;
  htmlFor?: string;
  optional?: boolean;
  help?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const keepErrorSpace = useContext(KeepFieldErrorSpace);
  const hadError = useRef(false);
  if (error) hadError.current = true;

  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <FormLabel htmlFor={htmlFor} optional={optional}>
        {label}
      </FormLabel>
      {children}
      {help && (
        <p id={htmlFor && `${htmlFor}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      {error ? (
        <p id={htmlFor && `${htmlFor}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        keepErrorSpace &&
        hadError.current && (
          <p aria-hidden className="invisible text-xs">
            &nbsp;
          </p>
        )
      )}
    </div>
  );
}

/**
 * Lays out `FormField`s: one column on small screens, two from `sm`. A field
 * that needs the full width takes `className="sm:col-span-2"`.
 */
export function FormGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid gap-4 sm:grid-cols-2', className)}>{children}</div>;
}

/**
 * A part of a long form, such as the buyer or the payment of a document. With
 * `collapsible`, it is a row that is folded away until needed, with a summary
 * of what it holds on the right (such as "Not filled in" or the buyer's
 * name). Without, a heading over the fields.
 */
export function FormSection({
  title,
  summary,
  description,
  collapsible = false,
  defaultOpen = false,
  open,
  onOpenChange,
  children,
  className,
}: {
  title: ReactNode;
  summary?: ReactNode;
  description?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  const body = (
    <div className="flex flex-col gap-4 pt-1 pb-5">
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {children}
    </div>
  );

  if (!collapsible) {
    return (
      <section className={cn('flex flex-col gap-3 border-b pt-3', className)}>
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-sm">{title}</h3>
          {summary && <span className="text-xs text-muted-foreground">{summary}</span>}
        </div>
        {body}
      </section>
    );
  }

  return (
    <Collapsible
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={onOpenChange}
      className={cn('group/section border-b', className)}
    >
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="text-sm">{title}</span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="truncate">{summary}</span>
          <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-open/section:rotate-90" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>{body}</CollapsibleContent>
    </Collapsible>
  );
}
