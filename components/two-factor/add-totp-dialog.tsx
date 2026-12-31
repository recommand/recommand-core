import { FormDialog } from "@core/components/form-dialog";
import { FormField } from "@core/components/form-section";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { QRCodeSVG } from "qrcode.react";
import { type FunctionComponent, useState } from "react";
import { type ConfirmationMethod, twoFactorClient } from "./types";
import { useConfirmation } from "./use-confirmation";

type Setup = { challenge: string; secret: string; uri: string };

/** Adds an authenticator app: confirm that it's the user, scan the QR code, and enter a code the app shows. */
export const AddTotpDialog: FunctionComponent<{
  confirmationMethods: ConfirmationMethod[];
  /** With the recovery codes to show, when this turned two-factor authentication on. */
  onAdded: (recoveryCodes: string[] | null) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}> = ({ confirmationMethods, onAdded, onOpenChange, open }) => {
  const { t } = useTranslation();
  const confirmation = useConfirmation(confirmationMethods);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");

  const reset = () => {
    confirmation.reset();
    setSetup(null);
    setCode("");
    setName("");
  };

  const start = async () => {
    const response = await twoFactorClient.account["two-factor"].totp.setup.$post({ json: { confirmation: await confirmation.confirm() } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    setSetup({ challenge: data.challenge, secret: data.secret, uri: data.uri });
    setName(t`Authenticator app`);

    // The dialog stays open for the next step
    return false;
  };

  const add = async ({ challenge }: Setup) => {
    const response = await twoFactorClient.account["two-factor"].totp.$post({ json: { challenge, code, name: name.trim() } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    toast.success(t`Authenticator app added`);
    onAdded(data.recoveryCodes);
  };

  return (
    <FormDialog
      canSubmit={setup ? code.trim() !== "" && name.trim() !== "" : confirmation.isFilled}
      description={
        setup
          ? t`Scan the QR code with your authenticator app, then enter the code it shows.`
          : t`Use an app such as 1Password, Google Authenticator or Microsoft Authenticator to get a code each time you log in.`
      }
      onClosed={reset}
      onOpenChange={onOpenChange}
      onSubmit={() => (setup ? add(setup) : start())}
      open={open}
      size="sm"
      submitLabel={setup ? t`Add` : t`Continue`}
      title={t`Add authenticator app`}
    >
      {setup ? (
        <>
          <div className="flex flex-col items-center gap-3">
            {/* Always dark on white, which scanners need */}
            <div className="rounded-lg border bg-white p-3">
              <QRCodeSVG aria-label={t`QR code for your authenticator app`} role="img" size={176} value={setup.uri} />
            </div>

            <div className="flex flex-col items-center gap-1 text-center">
              <span className="text-xs text-muted-foreground">{t`Can't scan it? Enter this key in the app:`}</span>
              <span className="font-mono text-xs break-all">{setup.secret.match(/.{1,4}/g)?.join(" ")}</span>
              <Button
                onClick={() => {
                  navigator.clipboard.writeText(setup.secret);
                  toast.success(t`Copied to clipboard`);
                }}
                size="sm"
                type="button"
                variant="link"
              >
                {t`Copy key`}
              </Button>
            </div>
          </div>

          <FormField htmlFor="totp-code" label={t`Code`}>
            <Input
              autoComplete="one-time-code"
              autoFocus
              className="font-mono"
              id="totp-code"
              inputMode="numeric"
              onChange={(event) => setCode(event.target.value)}
              placeholder="123456"
              required
              value={code}
            />
          </FormField>

          <FormField help={t`To recognize it when you have several.`} htmlFor="totp-name" label={t`Name`}>
            <Input
              aria-describedby="totp-name-help"
              autoComplete="off"
              id="totp-name"
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </FormField>
        </>
      ) : (
        confirmation.field
      )}
    </FormDialog>
  );
};
