import { PasswordInput } from "@core/components/form/password-input";
import { FormField } from "@core/components/form-section";
import { Input } from "@core/components/ui/input";
import { useTranslation } from "@core/hooks/use-translation";
import { type Confirmation, confirmWithPasskey } from "@core/lib/passkey-actions";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ConfirmationMethod } from "./types";

/**
 * Has the user confirm a change to how they log in, with one of `methods`: the first one unless they
 * pick another. Show `field` in the form, and call `confirm` when it's submitted.
 */
export const useConfirmation = (
  methods: ConfirmationMethod[]
): {
  /** What to send with the change. Asks for the passkey when that's what the user confirms with. */
  confirm: () => Promise<Confirmation>;
  field: ReactNode;
  isFilled: boolean;
  reset: () => void;
} => {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<ConfirmationMethod | null>(null);
  const [value, setValue] = useState("");
  const usable = methods.filter((method) => method !== "passkey" || browserSupportsWebAuthn());
  const method = chosen ?? usable[0] ?? methods[0] ?? "password";

  const choose = (next: ConfirmationMethod | null) => {
    setChosen(next);
    setValue("");
  };

  const alternatives: Record<ConfirmationMethod, string> = {
    code: t`Use a two-factor code instead`,
    passkey: t`Use a passkey instead`,
    password: t`Use your password instead`,
  };

  const inputs: Record<ConfirmationMethod, ReactNode> = {
    code: (
      <FormField
        className="w-full"
        help={t`A code from your authenticator app, or a recovery code.`}
        htmlFor="two-factor-confirmation"
        label={t`Two-factor code`}
      >
        <Input
          aria-describedby="two-factor-confirmation-help"
          autoCapitalize="off"
          autoComplete="one-time-code"
          id="two-factor-confirmation"
          onChange={(event) => setValue(event.target.value)}
          required
          spellCheck={false}
          value={value}
        />
      </FormField>
    ),
    passkey: (
      <p className="flex items-start gap-2 text-sm text-pretty text-muted-foreground">
        <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t`You'll be asked for your passkey, to confirm that it's you.`}
      </p>
    ),
    password: (
      <FormField className="w-full" help={t`To confirm that it's you.`} htmlFor="two-factor-confirmation" label={t`Password`}>
        <PasswordInput
          aria-describedby="two-factor-confirmation-help"
          autoComplete="current-password"
          id="two-factor-confirmation"
          onChange={(event) => setValue(event.target.value)}
          required
          value={value}
        />
      </FormField>
    ),
  };

  return {
    confirm: async () => (method === "passkey" ? confirmWithPasskey(t) : method === "code" ? { code: value } : { password: value }),
    field: (
      <div className="flex flex-col items-start gap-2">
        {inputs[method]}

        {usable
          .filter((other) => other !== method)
          .map((other) => (
            <button
              className="text-xs underline underline-offset-4 hover:text-foreground/80"
              key={other}
              onClick={() => choose(other)}
              type="button"
            >
              {alternatives[other]}
            </button>
          ))}
      </div>
    ),
    isFilled: method === "passkey" || value.trim() !== "",
    reset: () => choose(null),
  };
};
