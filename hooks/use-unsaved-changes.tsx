import { ConfirmDialog } from '@core/components/confirm-dialog';
import { useTranslation } from '@core/hooks/use-translation';
import { isPublicPath } from '@core/lib/public-paths';
import { useUserStore } from '@core/lib/user-store';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { type Location, useBlocker, useLocation } from 'react-router';

export type ShouldBlockNavigation = (current: Location, next: Location) => boolean;

/** The wording of the question, for changes that are not edits, such as a secret shown once. */
export interface UnsavedChangesPrompt {
  title?: string;
  description?: string;
  confirmButtonText?: string;
  cancelButtonText?: string;
}

export interface UnsavedChangesOptions {
  shouldBlock?: ShouldBlockNavigation;
  prompt?: UnsavedChangesPrompt;
}

const pageOrQueryChanges: ShouldBlockNavigation = (current, next) =>
  current.pathname !== next.pathname || current.search !== next.search;

/**
 * Navigations that are never held: to a public page such as the login page,
 * or once nobody is signed in, such as the redirect after signing out.
 * Holding them would leave a signed-out user on a page they can no longer use.
 */
function isLeavingSession(next: Location) {
  return useUserStore.getState().user === null || isPublicPath(next.pathname);
}

/**
 * Keeps unsaved changes from being lost without asking. While `isDirty`:
 *
 * - closing or reloading the tab asks through the browser's own prompt;
 * - leaving the page in the app, also with the back button, asks first;
 * - `guard(action)` asks before running an action of the page that would
 *   drop the changes, such as switching to another item;
 *   `runUnguarded(action)` runs one without asking, such as leaving after
 *   the item was deleted.
 *
 * Render `prompt` in the page: it is the question, shown when needed. A
 * router supports one such guard at a time, so use the hook once per page;
 * `useEntityPanel` already uses it for its panel.
 *
 * `shouldBlock` decides which navigations drop the changes: by default any
 * change of page or query string. `prompt` changes the wording of the question.
 */
export function useUnsavedChanges(
  isDirty: boolean,
  { shouldBlock = pageOrQueryChanges, prompt: wording = {} }: UnsavedChangesOptions = {},
): {
  guard: (action: () => void) => void;
  runUnguarded: (action: () => void) => void;
  prompt: ReactNode;
  isPrompting: boolean;
} {
  const { t } = useTranslation();
  const location = useLocation();
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const shouldBlockRef = useRef(shouldBlock);
  shouldBlockRef.current = shouldBlock;
  // Lets the next navigation through, once an action has been confirmed. A
  // navigation back in history only arrives after the action returns, so the
  // pass lasts until it is used or the location changes.
  const allowNavigationRef = useRef(false);
  const pendingActionRef = useRef<(() => void) | null>(null);
  // The prompt reports its closing after a discard too, which must not count as keeping.
  const discardedRef = useRef(false);
  const [hasPendingAction, setHasPendingAction] = useState(false);

  const blocker = useBlocker(
    useCallback(
      ({
        currentLocation,
        nextLocation,
      }: {
        currentLocation: Location;
        nextLocation: Location;
      }) => {
        if (allowNavigationRef.current) {
          allowNavigationRef.current = false;
          return false;
        }
        if (isLeavingSession(nextLocation)) return false;
        return isDirtyRef.current && shouldBlockRef.current(currentLocation, nextLocation);
      },
      [],
    ),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every change of location.
  useEffect(() => {
    allowNavigationRef.current = false;
  }, [location.key]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers show their prompt only when `returnValue` is set.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const runUnguarded = useCallback((action: () => void) => {
    allowNavigationRef.current = true;
    action();
  }, []);

  const guard = useCallback((action: () => void) => {
    if (!isDirtyRef.current) {
      action();
      return;
    }
    pendingActionRef.current = action;
    setHasPendingAction(true);
  }, []);

  const isBlocked = blocker.state === 'blocked';
  const isPrompting = hasPendingAction || isBlocked;

  const discard = () => {
    discardedRef.current = true;
    const action = pendingActionRef.current;
    pendingActionRef.current = null;
    setHasPendingAction(false);
    if (action) runUnguarded(action);
    else if (blocker.state === 'blocked') blocker.proceed();
  };

  const keep = () => {
    pendingActionRef.current = null;
    setHasPendingAction(false);
    if (blocker.state === 'blocked') blocker.reset();
  };

  const prompt = isPrompting ? (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (discardedRef.current) discardedRef.current = false;
        else keep();
      }}
      title={wording.title ?? t`Discard unsaved changes?`}
      description={
        wording.description ?? t`Your changes have not been saved. They are lost if you continue.`
      }
      confirmButtonText={wording.confirmButtonText ?? t`Discard changes`}
      cancelButtonText={wording.cancelButtonText ?? t`Keep editing`}
      onConfirm={discard}
    />
  ) : null;

  return { guard, runUnguarded, prompt, isPrompting };
}
