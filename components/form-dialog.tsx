import { Button } from '@core/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@core/components/ui/dialog';
import { Spinner } from '@core/components/ui/spinner';
import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import { type FormEvent, type ReactElement, type ReactNode, useState } from 'react';

const sizeClasses = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-160',
};

interface FormDialogProps {
  title: ReactNode;
  description?: ReactNode;
  /** 448px, 512px (the default) or 640px wide. */
  size?: keyof typeof sizeClasses;
  /** The element that opens the dialog. Leave it out to open the dialog with `open`. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Runs once the dialog has closed and its closing animation is over: reset the form here. */
  onClosed?: () => void;
  submitLabel: string;
  cancelLabel?: string;
  submitVariant?: 'default' | 'destructive-solid';
  /** Whether the form can be sent, such as when its required fields are filled in. */
  canSubmit?: boolean;
  /**
   * Sends the form, with its fields as `FormData`. The dialog stays open until
   * it is done: it closes when it succeeds, stays open when it returns
   * `false`, and shows the error when it throws.
   */
  onSubmit: (data: FormData) => unknown;
  /** The fields. */
  children: ReactNode;
  className?: string;
}

/**
 * A short task in a dialog, such as creating a key or inviting someone: a
 * title, the fields of one form, and Cancel with the main action at the
 * bottom right. Enter in a field sends the form.
 */
export function FormDialog({
  title,
  description,
  size = 'md',
  trigger,
  open: openProp,
  onOpenChange,
  onClosed,
  submitLabel,
  cancelLabel,
  submitVariant = 'default',
  canSubmit = true,
  onSubmit,
  children,
  className,
}: FormDialogProps) {
  const { t } = useTranslation();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Remounts the fields each time the dialog opens, so state kept inside them starts afresh.
  const [generation, setGeneration] = useState(0);
  const open = openProp ?? uncontrolledOpen;

  const setOpen = (next: boolean) => {
    if (!next && isSubmitting) return;
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || !canSubmit) return;
    setError(null);
    setIsSubmitting(true);
    let succeeded = false;
    try {
      succeeded = (await onSubmit(new FormData(event.currentTarget))) !== false;
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : t`Something went wrong. Try again.`,
      );
    } finally {
      setIsSubmitting(false);
    }
    if (succeeded) {
      if (openProp === undefined) setUncontrolledOpen(false);
      onOpenChange?.(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        setError(null);
        setGeneration((current) => current + 1);
        onClosed?.();
      }}
    >
      {trigger && <DialogTrigger render={trigger} />}
      <DialogContent
        className={cn('flex max-h-[calc(100dvh-2rem)] flex-col', sizeClasses[size], className)}
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
          <DialogHeader className="pr-8">
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {/* The fields scroll when the dialog is taller than the screen. The
              padding, cancelled by the negative margin, keeps focus rings
              inside the scrolling box, which would clip them otherwise. */}
          <div
            key={generation}
            className="-mx-6 -my-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-1"
          >
            {children}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={isSubmitting}
            >
              {cancelLabel ?? t`Cancel`}
            </Button>
            <Button type="submit" variant={submitVariant} disabled={isSubmitting || !canSubmit}>
              {isSubmitting && <Spinner aria-hidden />}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
