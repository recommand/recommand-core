import { FormDialog } from "@core/components/form-dialog";
import { FormField } from "@core/components/form-section";
import { Input } from "@core/components/ui/input";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { createPasskey, PasskeyRefusedError, startPasskeySetup, suggestPasskeyName } from "@core/lib/passkey-actions";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { type FunctionComponent, useState } from "react";
import type { ConfirmationMethod } from "./types";
import { useConfirmation } from "./use-confirmation";

/** Adds a passkey: confirm that it's the user, then the browser makes the passkey. */
export const AddPasskeyDialog: FunctionComponent<{
  confirmationMethods: ConfirmationMethod[];
  /** With the recovery codes to show, when this turned two-factor authentication on. */
  onAdded: (recoveryCodes: string[] | null) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}> = ({ confirmationMethods, onAdded, onOpenChange, open }) => {
  const { t } = useTranslation();
  const suggestedName = suggestPasskeyName(t);
  const confirmation = useConfirmation(confirmationMethods);
  // Kept once the user has confirmed, so they can try again when the browser's prompt was closed
  const [options, setOptions] = useState<PublicKeyCredentialCreationOptionsJSON | null>(null);
  // Null until the user changes the suggestion
  const [name, setName] = useState<string | null>(null);
  const chosenName = (name ?? suggestedName).trim();

  const add = async () => {
    const confirmed = options ?? (await startPasskeySetup(await confirmation.confirm()));
    setOptions(confirmed);
    try {
      const recoveryCodes = await createPasskey(confirmed, chosenName, t);
      toast.success(t`Passkey added`);
      onAdded(recoveryCodes);
    } catch (error) {
      if (error instanceof PasskeyRefusedError) {
        setOptions(null);
        confirmation.reset();
      }

      throw error;
    }
  };

  return (
    <FormDialog
      canSubmit={chosenName !== "" && (options !== null || confirmation.isFilled)}
      description={t`Log in with your fingerprint, face, device PIN or security key instead of your password.`}
      onClosed={() => {
        confirmation.reset();
        setName(null);
        setOptions(null);
      }}
      onOpenChange={onOpenChange}
      onSubmit={add}
      open={open}
      size="sm"
      submitLabel={t`Continue`}
      title={t`Add passkey`}
    >
      <FormField help={t`To recognize it when you have several.`} htmlFor="passkey-name" label={t`Name`}>
        <Input
          aria-describedby="passkey-name-help"
          autoComplete="off"
          id="passkey-name"
          maxLength={100}
          onChange={(event) => setName(event.target.value)}
          required
          value={name ?? suggestedName}
        />
      </FormField>

      {options ? null : confirmation.field}
    </FormDialog>
  );
};
