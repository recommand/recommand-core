import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@core/components/ui/alert-dialog';
import { Button } from '@core/components/ui/button';
import { Input } from '@core/components/ui/input';
import { Spinner } from '@core/components/ui/spinner';
import { useTranslation } from '@core/hooks/use-translation';
import { type ReactElement, type ReactNode, useId, useState } from 'react';

interface ConfirmDialogProps {
  /** The action and what it acts on, such as "Delete company". */
  title: ReactNode;
  /** What happens once confirmed, such as "Requests with this key stop working immediately." */
  description: ReactNode;
  confirmButtonText: string;
  /**
   * Runs the action. The dialog stays open until it is done: it closes when
   * it succeeds, stays open when it returns `false`, and shows the error when
   * it throws.
   */
  onConfirm: () => unknown;
  /** Shows the action as running, for one that the caller tracks itself. */
  isLoading?: boolean;
  /** The element that opens the dialog. Leave it out to open the dialog with `open`. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  variant?: 'default' | 'destructive';
  cancelButtonText?: string;
  /**
   * A value, such as the name of what is deleted, that has to be typed before
   * the action can be confirmed. For actions that remove a lot at once.
   */
  confirmText?: string;
  /** More content between the description and the buttons. */
  children?: ReactNode;
}

/**
 * Asks to confirm an action that cannot be undone, or that costs something,
 * such as deleting, revoking or cancelling.
 */
export function ConfirmDialog({
  title,
  description,
  confirmButtonText,
  onConfirm,
  isLoading = false,
  trigger,
  open: openProp,
  onOpenChange,
  variant = 'destructive',
  cancelButtonText,
  confirmText,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const inputId = useId();
  const open = openProp ?? uncontrolledOpen;
  const isPending = isRunning || isLoading;
  const isConfirmable = !confirmText || typed.trim() === confirmText.trim();

  const setOpen = (next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  const handleConfirm = async () => {
    if (isPending || !isConfirmable) return;
    setError(null);
    setIsRunning(true);
    try {
      const result = await onConfirm();
      if (result !== false) setOpen(false);
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : t`Something went wrong. Try again.`,
      );
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isPending) return;
        setOpen(next);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        setError(null);
        setTyped('');
      }}
    >
      {trigger && <AlertDialogTrigger render={trigger} />}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {confirmText && (
          <div className="flex flex-col gap-2">
            <label htmlFor={inputId} className="text-sm">
              {t`Type ${confirmText} to confirm.`}
            </label>
            <Input
              id={inputId}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleConfirm();
                }
              }}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={isPending}
            />
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {cancelButtonText ?? t`Cancel`}
          </AlertDialogCancel>
          <Button
            variant={variant === 'destructive' ? 'destructive-solid' : 'default'}
            onClick={handleConfirm}
            disabled={isPending || !isConfirmable}
          >
            {isPending && <Spinner aria-hidden />}
            {confirmButtonText}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
