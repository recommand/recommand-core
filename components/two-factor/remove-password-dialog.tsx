import type { Account } from "@core/api/account";
import { FormDialog } from "@core/components/form-dialog";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { confirmWithPasskey } from "@core/lib/passkey-actions";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { FunctionComponent } from "react";
import { useConfirmation } from "./use-confirmation";

const accountClient = rc<Account>("core");

/** Removes the password of a user who has a passkey. Only the passkey confirms it, which shows that it works. */
export const RemovePasswordDialog: FunctionComponent<{ onOpenChange: (open: boolean) => void; open: boolean }> = ({ onOpenChange, open }) => {
  const { t } = useTranslation();
  const fetchUser = useUserStore((state) => state.fetchUser);
  const { field } = useConfirmation(["passkey"]);

  const remove = async () => {
    const response = await accountClient.account.password.remove.$post({ json: { confirmation: await confirmWithPasskey(t) } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    toast.success(t`Password removed`);
    await fetchUser().catch((error) => console.error("Failed to refresh the user", error));
  };

  return (
    <FormDialog
      description={t`After this you log in with your passkey only. If you lose it, you need both access to your email and one of your recovery codes to get back in.`}
      onOpenChange={onOpenChange}
      onSubmit={remove}
      open={open}
      size="sm"
      submitLabel={t`Remove`}
      submitVariant="destructive-solid"
      title={t`Remove password`}
    >
      {field}
    </FormDialog>
  );
};
