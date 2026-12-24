import type { TranslationFunction } from "@core/lib/translations";

const hasName = (error: unknown, ...names: string[]) => error instanceof Error && names.includes(error.name);

/** Whether the user closed the browser's passkey prompt or let it time out, or another prompt replaced it. */
export const isPasskeyPromptDismissed = (error: unknown): boolean => hasName(error, "AbortError", "NotAllowedError");

/** What went wrong with a passkey, for the user. The browser's own messages are meant for developers. */
export const describePasskeyError = (error: unknown, t: TranslationFunction): string => {
  if (isPasskeyPromptDismissed(error)) {
    return t`The passkey prompt was closed or took too long. Try again.`;
  }

  if (hasName(error, "InvalidStateError")) {
    return t`This device already has a passkey for your account.`;
  }

  if (hasName(error, "ConstraintError", "NotSupportedError", "SecurityError", "UnknownError")) {
    return t`Your browser or device can't use a passkey here.`;
  }

  return error instanceof Error && error.message ? error.message : t`Something went wrong. Try again.`;
};
