import type { Account } from "@core/api/account";
import { PasswordInput } from "@core/components/form/password-input";
import { FormDialog } from "@core/components/form-dialog";
import { FormField } from "@core/components/form-section";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { type FunctionComponent, useEffect, useState } from "react";
import { type ConfirmationMethod, twoFactorClient } from "./types";
import { useConfirmation } from "./use-confirmation";

const accountClient = rc<Account>("core");

/** Sets a password for a user who logs in with a passkey, and confirms it with that. */
export const SetPasswordDialog: FunctionComponent<{ onOpenChange: (open: boolean) => void; open: boolean }> = ({ onOpenChange, open }) => {
  const { t } = useTranslation();
  const fetchUser = useUserStore((state) => state.fetchUser);
  const [methods, setMethods] = useState<ConfirmationMethod[]>(["passkey"]);
  const confirmation = useConfirmation(methods);
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const load = async () => {
      const response = await twoFactorClient.account["two-factor"].$get();
      const data = await response.json();
      if (!cancelled && data.success) {
        setMethods(data.confirmationMethods);
      }
    };
    load().catch((error) => console.error("Failed to load what the user can confirm with", error));

    return () => {
      cancelled = true;
    };
  }, [open]);

  const save = async () => {
    if (password !== repeated) {
      throw new Error(t`Passwords do not match`);
    }

    if (password.length < 8) {
      throw new Error(t`Password must be at least 8 characters`);
    }

    const response = await accountClient.account.password.$post({
      json: { confirmation: await confirmation.confirm(), newPassword: password },
    });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    toast.success(t`Password set`);
    // Closed first: once the user has loaded again, the page shows the dialog to change the password in its place
    onOpenChange(false);
    await fetchUser().catch((error) => console.error("Failed to refresh the user", error));
  };

  return (
    <FormDialog
      canSubmit={password !== "" && repeated !== "" && confirmation.isFilled}
      description={t`Use at least 8 characters. When you log in with it, you're also asked for your passkey or a two-factor code.`}
      onClosed={() => {
        confirmation.reset();
        setPassword("");
        setRepeated("");
      }}
      onOpenChange={onOpenChange}
      onSubmit={save}
      open={open}
      size="sm"
      submitLabel={t`Set password`}
      title={t`Set password`}
    >
      <FormField htmlFor="set-password" label={t`New password`}>
        <PasswordInput
          autoComplete="new-password"
          id="set-password"
          onChange={(event) => setPassword(event.target.value)}
          required
          value={password}
        />
      </FormField>

      <FormField htmlFor="set-password-repeated" label={t`Confirm new password`}>
        <PasswordInput
          autoComplete="new-password"
          id="set-password-repeated"
          onChange={(event) => setRepeated(event.target.value)}
          required
          value={repeated}
        />
      </FormField>

      {confirmation.field}
    </FormDialog>
  );
};
