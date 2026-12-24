import { AsyncButton } from "@core/components/async-button";
import { AuthHeading } from "@core/components/auth-layout";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { toast } from "@core/components/ui/sonner";
import { Spinner } from "@core/components/ui/spinner";
import { useTranslation } from "@core/hooks/use-translation";
import { describePasskeyError } from "@core/lib/passkey-errors";
import { finishLoginWithCode, finishLoginWithPasskey, LoginExpiredError, type PendingLogin } from "@core/lib/sign-in";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { type FormEvent, type FunctionComponent, useState } from "react";

type Method = PendingLogin["methods"][number];

/** The second step of logging in with a password, for a user with two-factor authentication. */
export const SecondFactorStep: FunctionComponent<{
  login: PendingLogin;
  onBack: () => void;
  onSignedIn: () => Promise<void>;
}> = ({ login, onBack, onSignedIn }) => {
  const { t } = useTranslation();
  // A passkey made on another device can't be used in a browser without support for them
  const methods = login.methods.filter((method) => method !== "passkey" || browserSupportsWebAuthn());
  const [method, setMethod] = useState<Method>(methods[0] ?? "recovery_code");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const show = (next: Method) => {
    setMethod(next);
    setCode("");
    setError(null);
  };

  const finish = async (run: () => Promise<void>) => {
    setError(null);
    try {
      await run();
      await onSignedIn();
    } catch (caught) {
      if (caught instanceof LoginExpiredError) {
        toast.error(caught.message);
        onBack();

        return;
      }

      setCode("");
      setError(describePasskeyError(caught, t));
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    await finish(async () => {
      const { recoveryCodesLeft } = await finishLoginWithCode(login, code);
      if (recoveryCodesLeft !== null) {
        toast.warning(
          recoveryCodesLeft === 1 ? t`You have 1 recovery code left` : t`You have ${recoveryCodesLeft} recovery codes left`,
          { description: t`You can make new ones under Account.` }
        );
      }
    });
    setIsSubmitting(false);
  };

  const alternatives: Record<Method, string> = {
    passkey: t`Use a passkey`,
    recovery_code: t`Use a recovery code`,
    totp: t`Use an authenticator app`,
  };

  const errorMessage = error ? (
    <p className="text-sm text-destructive" id="two-factor-error" role="alert">
      {error}
    </p>
  ) : null;

  const otherMethods = methods
    .filter((other) => other !== method)
    .map((other) => (
      <Button className="h-11 w-full" key={other} onClick={() => show(other)} size="lg" type="button" variant="outline">
        {alternatives[other]}
      </Button>
    ));

  return (
    <div className="flex flex-col gap-6">
      <AuthHeading
        description={
          {
            passkey: t`Confirm that it's you with your fingerprint, face, device PIN or security key.`,
            recovery_code: t`Enter one of the recovery codes you saved when you turned on two-factor authentication. Each code works once.`,
            totp: t`Enter the 6-digit code your authenticator app shows.`,
          }[method]
        }
        title={t`Two-factor authentication`}
      />

      {method === "passkey" ? (
        <div className="flex flex-col gap-2">
          {errorMessage}
          <AsyncButton className="h-11 w-full" onClick={() => finish(() => finishLoginWithPasskey(login))} size="lg">
            <KeyRound className="size-4" />
            {t`Continue with passkey`}
          </AsyncButton>
          {otherMethods}
        </div>
      ) : (
        <form className="flex flex-col gap-5" onSubmit={submitCode}>
          <div className="grid gap-2">
            <Label htmlFor="two-factor-code">{method === "totp" ? t`Code` : t`Recovery code`}</Label>
            <Input
              aria-describedby={error ? "two-factor-error" : undefined}
              aria-invalid={error ? true : undefined}
              autoCapitalize="off"
              autoComplete={method === "totp" ? "one-time-code" : "off"}
              autoFocus
              className="h-11 border-input px-3 font-mono"
              id="two-factor-code"
              inputMode={method === "totp" ? "numeric" : "text"}
              key={method}
              onChange={(event) => setCode(event.target.value)}
              placeholder={method === "totp" ? "123456" : "XXXX-XXXX-XXXX-XXXX"}
              required
              spellCheck={false}
              value={code}
            />
            {errorMessage}
          </div>

          <div className="flex flex-col gap-2">
            <Button className="h-11 w-full" disabled={isSubmitting || code.trim() === ""} size="lg" type="submit">
              {isSubmitting ? <Spinner aria-hidden /> : null}
              {t`Log in`}
            </Button>
            {otherMethods}
          </div>
        </form>
      )}

      <p className="text-center text-sm">
        <button className="font-semibold underline underline-offset-4" onClick={onBack} type="button">
          {t`Back to log in`}
        </button>
      </p>
    </div>
  );
};
