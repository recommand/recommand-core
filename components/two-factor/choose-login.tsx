import type { Account } from "@core/api/account";
import { AsyncButton } from "@core/components/async-button";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import { PasswordInput } from "@core/components/form/password-input";
import { Button } from "@core/components/ui/button";
import { Label } from "@core/components/ui/label";
import { toast } from "@core/components/ui/sonner";
import { Spinner } from "@core/components/ui/spinner";
import { useTranslation } from "@core/hooks/use-translation";
import { createPasskey, startPasskeySetup, suggestPasskeyName } from "@core/lib/passkey-actions";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { type FormEvent, type FunctionComponent, useState } from "react";
import { useLocation } from "react-router-dom";
import { RecoveryCodesDialog } from "./recovery-codes-dialog";

const accountClient = rc<Account>("core");

/** The location state for someone who already said that they want a passkey rather than a password. */
export const CHOOSE_PASSKEY = { chooseLogin: "passkey" } as const;

/**
 * What a new user sees once their email address is confirmed: they set the password they log in with from
 * then on, or create a passkey instead. It comes after the confirmation, so nobody can attach a password
 * or passkey to an account with someone else's address.
 */
export const ChooseLogin: FunctionComponent = () => {
  const { t } = useTranslation();
  const { fetchUser, logout, user } = useUserStore();
  const { state } = useLocation();
  const canUsePasskey = browserSupportsWebAuthn();
  const [usesPassword, setUsesPassword] = useState(!canUsePasskey || state?.chooseLogin !== CHOOSE_PASSKEY.chooseLogin);
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : t`Something went wrong. Try again.`);
    }
  };

  // The rest of the app opens once the user has loaded again, with their way to log in
  const enterApp = () => run(fetchUser);

  const addPasskey = () =>
    run(async () => {
      const codes = await createPasskey(await startPasskeySetup(null), suggestPasskeyName(t), t);
      if (codes) {
        setRecoveryCodes(codes);
      } else {
        await fetchUser();
      }
    });

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    await run(async () => {
      if (password.length < 8) {
        throw new Error(t`Password must be at least 8 characters`);
      }

      const response = await accountClient.account.password.$post({ json: { confirmation: null, newPassword: password } });
      const data = await response.json();
      if (!data.success) {
        throw new Error(stringifyActionFailure(data.errors));
      }

      await fetchUser();
    });
    setIsSubmitting(false);
  };

  const signOut = async () => {
    try {
      await logout();
    } catch {
      toast.error(t`Failed to sign out`);
    }
  };

  const show = (withPassword: boolean) => {
    setUsesPassword(withPassword);
    setPassword("");
    setError(null);
  };

  return (
    <AuthLayout
      action={
        <AsyncButton onClick={signOut} size="sm" variant="outline">
          {t`Sign out`}
        </AsyncButton>
      }
    >
      <AuthHeading
        description={
          usesPassword
            ? t`You log in with your email address and this password from now on.`
            : t`You log in with your fingerprint, face, device PIN or security key from now on. You don't need a password.`
        }
        title={usesPassword ? t`Set your password` : t`Create your passkey`}
      />

      {usesPassword ? (
        <form className="flex flex-col gap-5" onSubmit={savePassword}>
          {/* For password managers, which save the password with it */}
          <input autoComplete="username" className="hidden" readOnly type="email" value={user?.email ?? ""} />
          <div className="grid gap-2">
            <Label htmlFor="new-password">{t`Password`}</Label>
            <PasswordInput
              autoComplete="new-password"
              className="h-11 border-input px-3"
              id="new-password"
              onChange={(event) => setPassword(event.target.value)}
              required
              value={password}
            />
          </div>

          <Button className="h-11 w-full" disabled={isSubmitting || password === ""} size="lg" type="submit">
            {isSubmitting ? <Spinner aria-hidden /> : null}
            {t`Continue`}
          </Button>
        </form>
      ) : (
        <AsyncButton className="h-11 w-full" onClick={addPasskey} size="lg">
          <KeyRound className="size-4" />
          {t`Create passkey`}
        </AsyncButton>
      )}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {canUsePasskey ? (
        <Button className={error ? "-mt-1 h-11 w-full" : "-mt-4 h-11 w-full"} onClick={() => show(!usesPassword)} size="lg" type="button" variant="outline">
          {usesPassword ? <KeyRound className="size-4" /> : null}
          {usesPassword ? t`Use a passkey instead` : t`Use a password instead`}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t`This browser doesn't support passkeys`}</p>
      )}

      <RecoveryCodesDialog
        codes={recoveryCodes}
        onSaved={() => {
          setRecoveryCodes(null);
          enterApp();
        }}
      />
    </AuthLayout>
  );
};

/** Whether the user signed up or was invited without a password, and has no passkey yet. The server refuses everything but this choice until then. */
export const hasToChooseLogin = ({
  hasPassword,
  twoFactorEnabled,
  user,
}: Pick<ReturnType<typeof useUserStore.getState>, "hasPassword" | "twoFactorEnabled" | "user">) => !!user && !hasPassword && !twoFactorEnabled;

export const useHasToChooseLogin = () => useUserStore(hasToChooseLogin);
